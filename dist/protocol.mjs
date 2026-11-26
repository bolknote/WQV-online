import { tr, LocalizedError } from './i18n.mjs';
// Browser port of wqv_protocol.py, including the flow-control/disconnect fixes
// tested with the actual WQV-3. WQV Blink portions: Roger Braunstein, MIT.
// See third-party-notices.txt. This module has no DOM or native bridge.
import { hex, sleep, baudMask, selectBaudRate, linkParameters } from './irda.mjs';
import { LIMIT, b, ascii, text, fromHex as hx, concat, equal, starts, u16, PRIMARY, SECONDARY,
  parseCommand, makeCommand, attribute, packSCEP, unpackSCEP, pduSize, extractUPF,
  jpegFromUPF, jpegInfo, queryResponse, queryCommand, putCommand, sha256, toHex, checkWatchJPEG } from './formats.mjs';
import { HolidayCalendar, ColourCalendar } from './calendar.mjs';
import { WATCH_MODELS } from './watch-models.mjs';

const random = max => crypto.getRandomValues(new Uint32Array(1))[0] % max;
const stackID = () => crypto.getRandomValues(new Uint8Array(4)).map(v => v & 0x3e);

export class WQVClient {
  constructor(adapter, { signal = null, log = () => {}, progress = () => {}, maxBaud = 115200, expectedModel = null } = {}) {
    this.adapter = adapter; this.signal = signal; this.log = log; this.progress = progress;
    this.ourPort = 0xff; this.watchPort = 0xfe; this.upper = 1; this.lower = 0; this.session = 0;
    this.lastSent = null; this.lastIFrame = null; this.lastRX = 0;
    this.connected = false; this.isPrimary = true; this.turnIsOurs = true;
    this.disconnectConfirmed = false; this.disconnectAttempts = 0;
    this.txCredits = 1; this.rxCredits = 14; this.appBuffer = new Uint8Array();
    this.primaryID = PRIMARY; this.secondaryID = SECONDARY; this.model = null; this.peerID = null;
    this.localBaudRates = baudMask(Math.min(maxBaud, adapter.maxBaud ?? maxBaud));
    if (expectedModel !== null && ![3, 10].includes(expectedModel)) throw new RangeError('Expected WQV-3 or WQV-10.');
    this.expectedModel = expectedModel;
  }
  get calendarProfile() { return WATCH_MODELS[this.model === 10 || (!this.model && this.expectedModel === 10) ? 'wqv10' : 'wqv3']; }
  async applyLinkSpeed(baud) {
    await this.adapter.setSIRSpeed(baud);
    this.log('info', tr('IrLAP negotiated {0} bit/s.', baud));
  }
  async resetLinkSpeed() {
    if (this.adapter.opened && this.adapter.configured) await this.adapter.setSIRSpeed(9600);
  }
  check() { this.signal?.throwIfAborted(); this.adapter.assertOpen(); }
  seq({ data = false, upper = false, lower = false } = {}) {
    this.upper = (this.upper + 2 * +upper) & 15; this.lower = (this.lower + 2 * +lower) & 15;
    return (this.upper << 4) | (data ? this.lower : 1);
  }
  packet(direction, frame) { this.log(direction, `${hex([frame.address, frame.control])} [${frame.data.length}] ${hex(frame.data)}`); }
  async send(data = new Uint8Array(), control = null, address = null, bof = 11) {
    this.check();
    control ??= this.seq(); address ??= this.ourPort;
    const gap = 5 - (performance.now() - this.lastRX);
    if (gap > 0) await sleep(gap);
    this.lastSent = { address, control, data }; this.turnIsOurs = false;
    this.packet('tx-frame', this.lastSent);
    await this.adapter.sendFrame(address, control, data, bof);
  }
  async read(timeout = 2000, optional = false) {
    let deadline = performance.now() + timeout, retries = 0;
    while (true) {
      this.check();
      if (performance.now() >= deadline) {
        if (optional) return null;
        if (retries >= 2 || !this.connected || !this.lastSent) throw new LocalizedError(tr("The watch did not respond. Check IR → PC mode and infrared alignment (CRC errors: {0}).", this.adapter.decoder.badCRC));
        if (this.isPrimary) {
          const { address, control, data } = this.lastSent;
          await this.send(data, control, address);
        }
        retries++; deadline = performance.now() + timeout;
      }
      const frame = await this.adapter.receiveFrame(Math.max(1, Math.min(150, deadline - performance.now())));
      if (!frame) continue;
      this.packet('rx-frame', frame);
      if (this.lastSent && frame.address === this.lastSent.address && frame.control === this.lastSent.control && equal(frame.data, this.lastSent.data)) continue;
      this.lastRX = performance.now(); this.turnIsOurs = Boolean(frame.control & 0x10);
      if (!(frame.control & 1) && frame.data.length) {
        const identity = `${frame.address}/${frame.control & 14}/${toHex(frame.data)}`;
        if (identity === this.lastIFrame) { await this.send(); continue; }
        this.lastIFrame = identity;
      }
      return frame;
    }
  }
  expect(frame, { prefix, exact, ack = false } = {}) {
    if (!frame) throw new LocalizedError(tr("No expected reply from the watch."));
    if (frame.address !== this.watchPort) throw new LocalizedError(tr("Packet from another IrDA device: {0}.", frame.address.toString(16)));
    if (ack && ((frame.control & 15) !== 1 || frame.data.length)) throw new LocalizedError(tr("Expected an IrLAP acknowledgement."));
    if (prefix && !starts(frame.data, prefix)) throw new LocalizedError(tr("Invalid reply: {0}; expected {1}.", hex(frame.data.slice(0, 40)), hex(prefix)));
    if (exact && !equal(frame.data, exact)) throw new LocalizedError(tr("Invalid reply: {0}; expected {1}.", hex(frame.data.slice(0, 40)), hex(exact)));
    return frame.data;
  }
  async dataFrame(timeout = 12000) {
    const deadline = performance.now() + timeout; let retries = 0;
    while (performance.now() < deadline && retries < 10) {
      const frame = await this.read(Math.min(1000, deadline - performance.now()), true);
      if (!frame) { if (this.isPrimary) await this.send(); retries++; continue; }
      if (frame.address !== this.watchPort) continue;
      if (frame.control === 0x53) throw new LocalizedError(tr("The watch closed the connection."));
      if (frame.data.length) return frame;
      if ((frame.control & 15) === 1) await this.send();
    }
    throw new LocalizedError(tr("The watch stopped sending data."));
  }
  async openPrimary(timeout = 15000) {
    await this.adapter.setupSIR();
    const source = stackID(), deadline = performance.now() + timeout;
    let response = null;
    this.progress(tr("Finding watch"), tr("Select IR → PC on the watch."));
    while (performance.now() < deadline && !response) {
      for (let slot = 0; slot < 6; slot++) {
        this.check();
        await this.send(concat(b(1), source, b(255, 255, 255, 255, 1, slot, 0)), 0x3f, 0xff);
        const frame = await this.read(150, true);
        if (frame?.address === 0xfe && frame.control === 0xbf && frame.data.length >= 31 && equal(frame.data.slice(5, 9), source) && /^CASIO WIC 241[12]\/IR$/.test(text(frame.data.slice(15)))) {
          response = frame.data; break;
        }
        if (performance.now() >= deadline) break;
      }
    }
    if (!response) throw new LocalizedError(tr('Watch not found. Select IR → PC and face the watch toward the adapter.'));
    this.peerID = response.slice(1, 5); this.model = text(response).includes('2411/IR') ? 3 : 10;
    if (this.expectedModel !== null && this.model !== this.expectedModel) throw new LocalizedError(tr('Found WQV-{0}. Open its application in Programs; this application is for WQV-{1}.', this.model, this.expectedModel));
    this.progress(tr("Connecting to watch"), `Casio WQV-${this.model}, IrLAP / IrCOMM`);
    this.watchPort = 2 * (random(0x7e) + 1); this.ourPort = this.watchPort + 1;
    const parameters = linkParameters(this.localBaudRates);
    await this.send(concat(source, this.peerID, b(this.watchPort), parameters), 0x93, 0xff);
    const accepted = await this.read();
    if (accepted.address !== this.watchPort || accepted.control !== 0x73 || !starts(accepted.data, concat(this.peerID, source))) throw new LocalizedError(tr("The watch did not accept the IrLAP connection parameters."));
    const { baud } = selectBaudRate(accepted.data.subarray(8), this.localBaudRates);
    await this.applyLinkSpeed(baud);
    this.connected = true; this.upper = 1; this.lower = 0;
    await this.send(hx('80030100'), this.seq({ data: true }));
    this.expect(await this.dataFrame(), { exact: hx('83008100') });
    await this.send(hx('80030201'), this.seq({ data: true, upper: true, lower: true }));
    this.expect(await this.read(), { ack: true });
    this.session = random(11) + 4;
    await this.send(b(0x83, this.session, 1, 0, 14), this.seq({ data: true, lower: true }));
    this.expect(await this.dataFrame(), { prefix: b(0x80 | this.session, 3) });
    await this.send(new Uint8Array(), this.seq({ upper: true }));
    await this.read(2000, true);
    this.log('ok', tr("Casio WQV-{0} session opened.", this.model));
  }
  async closeLink() {
    try {
      await this.send(b(0x83, this.session, 2, 1), this.seq({ data: true, lower: true }));
      await this.read(2000, true);
      await this.send(new Uint8Array(), this.seq({ lower: true })); await this.read(2000, true);
      await this.send(new Uint8Array(), 0x53); await this.read(2000, true);
    } finally { this.connected = false; await this.resetLinkSpeed(); }
  }
  async acceptSecondaryLink(frame, localID) {
    if (frame.control !== 0x93 || frame.data.length < 12 || !starts(frame.data, concat(this.peerID, localID))) throw new LocalizedError(tr("No connection parameters from the watch."));
    const { baud, commonRates } = selectBaudRate(frame.data.subarray(9), this.localBaudRates);
    this.ourPort = frame.data[8]; this.watchPort = this.ourPort + 1;
    // The final UA is sent at discovery speed. sendFrame waits for the FIFO
    // to drain before returning, so the port changes speed only afterwards.
    await this.send(concat(localID, this.peerID, linkParameters(commonRates, true)), 0x73);
    await this.applyLinkSpeed(baud);
    this.connected = true; this.rxCredits = 14;
  }
  async switchToReceive(command = 1) {
    await this.send(concat(b(3, this.session, 0, 0, command), this.model === 10 ? b(0, 0) : b()), this.seq({ data: true, lower: true }));
    this.expect(await this.dataFrame(), { prefix: b(this.session, 3) });
    await this.send(b(), this.seq({ upper: true }));
    this.expect(await this.dataFrame(), { prefix: b(this.session, 3, 0, 0, 0x0d) });
    await this.send(b(), this.seq({ upper: true })); await this.read(); await this.closeLink();
    this.isPrimary = false; this.ourPort = 0xfe; this.watchPort = 0xff;
    this.upper = 1; this.lower = 0; this.lastIFrame = null;
    let frame = await this.read(5000);
    if (frame.control !== 0x3f || !starts(frame.data, concat(b(1), this.peerID))) throw new LocalizedError(tr("No request from the watch after changing roles."));
    const localID = stackID();
    await this.send(concat(b(1), localID, this.peerID, hx('010500842500'), ascii('WEB-WQV\0')), 0xbf);
    while (true) {
      frame = await this.read();
      if (starts(frame.data, concat(b(1), this.peerID, hx('ffffffff01ff')))) break;
    }
    frame = await this.read();
    await this.acceptSecondaryLink(frame, localID);
    this.expect(await this.dataFrame(), { prefix: hx('80010100') });
    await this.send(hx('81008100'), this.seq({ data: true, upper: true }));
    let negotiation = 0, ready = false;
    for (let i = 0; i < 20; i++) {
      frame = await this.read(); const data = frame.data;
      if (data.length === 5 && data[0] > 0x80 && data[0] <= 0x8f) {
        this.session = data[0] & 15;
        await this.send(b(0x83, this.session, 0x81, 0, 14), this.seq({ data: true, upper: true, lower: true })); ready = true; break;
      }
      if (starts(data, hx('000184'))) {
        const replies = [hx('01008400000100050100000009'), hx('0100840000010005020006000106010101')];
        if (negotiation >= replies.length) throw new LocalizedError(tr("Unexpected additional IAS request."));
        await this.send(replies[negotiation++], this.seq({ data: true, upper: true, lower: true }));
      } else if ((frame.control & 15) === 1) await this.send();
      else throw new LocalizedError(tr("Invalid IrCOMM negotiation packet: {0}.", hex(data)));
    }
    if (!ready) throw new LocalizedError(tr("Could not establish an IrCOMM connection."));
    for (const prefix of [b(this.session, 3, 0, 3), b(this.session, 3, 0, 12)]) {
      // The watch can poll with an empty RR before its service parameters.
      this.expect(await this.dataFrame(), { prefix }); this.rxCredits--;
      await this.send(b(), this.seq({ upper: true }));
    }
  }
  async disconnect() {
    this.disconnectConfirmed = false; this.disconnectAttempts = 0;
    try {
      // As secondary, RD asks the watch to send DISC. The watch may poll
      // once more first: return RD on that turn, then acknowledge DISC.
      const deadline = performance.now() + 3000;
      let maySend = true;
      while (performance.now() < deadline) {
        if (maySend) {
          if (this.disconnectAttempts >= 3) break;
          await this.send(b(), 0x53); this.disconnectAttempts++; maySend = false;
        }
        const frame = await this.read(Math.min(1000, Math.max(1, deadline - performance.now())), true);
        if (!frame) break;
        if (frame.address !== this.watchPort) continue;
        if (frame.control === 0x53) {
          await this.send(b(), 0x73); this.disconnectConfirmed = true; break;
        }
        if (this.isPrimary && frame.control === 0x73) { this.disconnectConfirmed = true; break; }
        maySend = this.isPrimary || Boolean(frame.control & 0x10);
      }
    } finally { this.connected = false; await this.resetLinkSpeed(); }
  }
  async close() {
    const previous = this.signal; this.signal = null;
    try {
      if (this.connected && this.adapter.opened && !this.adapter.readError) {
        if (!this.isPrimary && !this.turnIsOurs) await this.read(500, true);
        if (this.isPrimary || this.turnIsOurs) await this.disconnect();
      }
    } catch (error) { this.log('info', tr("Closing session: {0}", error)); }
    finally {
      this.connected = false; this.signal = previous;
      if (this.adapter.opened && !this.adapter.readError) { await this.adapter.pauseReader(); await this.resetLinkSpeed(); }
    }
  }
  async receiveSCEPFile(frame) {
    let stream = b(), position = 0; const packets = [];
    while (true) {
      const data = this.expect(frame, { prefix: b(this.session, 3) });
      if (data.length < 3) throw new LocalizedError(tr("Truncated TinyTP packet."));
      if (data.length > 3) {
        this.rxCredits--; const controls = data[3];
        if (data.length < 4 + controls) throw new LocalizedError(tr("Truncated IrCOMM control bytes."));
        const payload = data.slice(4 + controls); packets.push(payload); stream = concat(stream, payload);
        this.progress(tr("Receiving photo"), tr("Bytes received: {0}", stream.length), null);
      }
      if (stream.length > LIMIT) throw new LocalizedError(tr("The photo exceeds the size limit."));
      let complete = false;
      while (position < stream.length) {
        const view = stream.subarray(position), size = pduSize(view);
        if (size === null || view.length < size) break;
        const offset = view[3] === 255 ? 6 : 4;
        complete = Boolean(view[offset + 1] & 0x80); position += size;
        if (complete) { if (position !== stream.length) throw new LocalizedError(tr("Extra data after the photo.")); break; }
      }
      if (this.rxCredits <= 6) {
        await this.send(b(3, this.session, 6), this.seq({ data: true, upper: true, lower: true })); this.rxCredits += 6;
      } else await this.send(b(), this.seq({ upper: true }));
      if (complete) return { packets, command: unpackSCEP(stream) };
      frame = await this.dataFrame();
    }
  }
  async receiveCollection({ maxImages = 0, onImage = async () => {} } = {}) {
    await this.read(); await this.send();
    this.expect(await this.dataFrame(), { prefix: b(this.session, 3, 0, 0, 0, 0x10) });
    this.rxCredits--; await this.send(b(), this.seq({ upper: true })); this.expect(await this.read(), { ack: true });
    const ident = hx('03000000001101301004080074030000000008007403100000001166723a310d0a69643a4c494e4b20515732343131202020202020200d0a');
    ident[1] = this.session;
    await this.send(ident, this.seq({ data: true, lower: true }));
    this.expect(await this.dataFrame(), { exact: b(this.session, 3, 1) });
    await this.send(b(), this.seq({ upper: true }));
    for (const command of ['RIMG', 'RINF', 'RCMD']) {
      const data = this.expect(await this.dataFrame(), { prefix: b(this.session, 3, 0, 0) }); this.rxCredits--;
      if (text(data.slice(-4)) !== command) throw new LocalizedError(tr("Invalid capabilities request sequence."));
      await this.send(queryResponse(data), this.seq({ data: true, upper: true, lower: true }));
      this.expect(await this.dataFrame(), { exact: b(this.session, 3, 1) });
      await this.send(b(), this.seq({ upper: true }));
    }
    const images = [];
    while (true) {
      const frame = await this.dataFrame();
      const data = this.expect(frame, { prefix: b(this.session, 3, 0, 0, 0) });
      if (starts(data, b(this.session, 3, 0, 0, 0, 0x30))) { await this.disconnect(); break; }
      if (!starts(data, b(this.session, 3, 0, 0, 0, 0x20))) throw new LocalizedError(tr("Unexpected photo transfer packet."));
      this.progress(tr("Receiving photo {0}", images.length + 1), tr("Keep the watch and adapter still."));
      const { packets, command } = await this.receiveSCEPFile(frame), fields = parseCommand(command);
      const nameBytes = fields.attributes.FIL0 || ascii('WQV.UPF');
      const filename = text(nameBytes).replace(/[\0 ]+$/g, ''), upf = extractUPF(command), jpeg = jpegFromUPF(upf);
      const info = jpegInfo(jpeg), digest = await sha256(jpeg);
      const archive = { format: 'casio-wqv-transfer-v1', model: this.model, filename,
        jpeg_sha256: digest, dimensions: [info.width, info.height], packets: packets.map(toHex) };
      const image = { id: digest, name: filename.replace(/\.UPF$/i, ''), jpeg, upf, archive,
        width: info.width, height: info.height, receivedAt: new Date().toISOString() };
      await onImage(image); images.push(image);
      this.log('ok', tr("Photo {0}: {1}, {2}×{3}, {4} bytes.", images.length, filename, info.width, info.height, jpeg.length));
      const reply = makeCommand([attribute('RPL0', nameBytes, true)], { id: fields.id, reply: 0x40, destination: fields.source, source: fields.destination });
      this.expect(await this.read(), { ack: true });
      await this.send(concat(b(3, this.session, 0, 0), packSCEP(reply)[0]), this.seq({ data: true, lower: true }));
      this.expect(await this.dataFrame(), { exact: b(this.session, 3, 1) });
      if (maxImages && images.length >= maxImages) { await this.disconnect(); break; }
      await this.send(b(), this.seq({ upper: true }));
    }
    return images;
  }
  async download({ current = false, ...options } = {}) {
    if (!this.connected) await this.openPrimary();
    await this.switchToReceive(current ? 0 : 1);
    return this.receiveCollection(options);
  }
  primaryIngest(frame) {
    if (frame.address !== this.watchPort) throw new LocalizedError(tr("Packet from another IrDA connection."));
    if ([0x53, 0x1f].includes(frame.control)) throw new LocalizedError(tr("The watch closed the connection."));
    if (!(frame.control & 1)) {
      const sequence = (frame.control >> 1) & 7;
      if (sequence !== this.upper >> 1) throw new LocalizedError(tr("IrLAP frames are out of sequence."));
      this.upper = 2 * ((sequence + 1) & 7) + 1;
      const data = frame.data;
      if (starts(data, b(this.session, 3)) && data.length >= 3) {
        this.txCredits += data[2] & 0x7f;
        if (data.length > 3) {
          this.rxCredits--; const controls = data[3];
          if (4 + controls > data.length) throw new LocalizedError(tr("Truncated IrCOMM parameters."));
          this.appBuffer = concat(this.appBuffer, data.slice(4 + controls));
          if (this.appBuffer.length > LIMIT) throw new LocalizedError(tr("The IrCOMM stream is too large."));
        }
      } else if (data.length) throw new LocalizedError(tr("Unexpected IrLMP service data: {0}.", hex(data)));
      return true;
    }
    return false;
  }
  async primaryExchange(payload = null) {
    if (payload !== null) await this.send(payload, this.seq({ data: true, lower: true }));
    else await this.send();
    const information = payload !== null ? this.lastSent : null;
    const expected = ((this.lower >> 1) + 1) & 7, pending = this.lower >> 1;
    const deadline = performance.now() + 12000;
    let retries = 0, acknowledged = false;
    for (let i = 0; i < 32 && performance.now() < deadline; i++) {
      const frame = await this.read(Math.min(2000, Math.max(1, deadline - performance.now())));
      if (this.primaryIngest(frame)) await this.send(); // ACK before using the service reply.
      else {
        const kind = frame.control & 15, nr = frame.control >> 5;
        if (frame.data.length || ![1, 5, 9, 13].includes(kind) || (nr !== expected && nr !== pending))
          throw new LocalizedError(tr("The watch did not acknowledge the sent frame."));
        if (nr === expected) acknowledged = true;
        if (!(frame.control & 0x10)) continue;
        if (kind === 1 && nr === expected) return;
        if (kind === 5 || nr === expected) {
          // RNR can acknowledge the frame while asking us to wait. Poll;
          // never resend a photo's data merely because the peer is busy.
          await sleep(100); this.check(); await this.send(); continue;
        }
        if (information && !acknowledged && retries < 3) {
          this.log('info', tr('Recovering the connection · retry {0}.', ++retries));
          // Repeat the same N(S) and TinyTP payload, with the current N(R).
          // This is not another command/PUT and consumes no extra credits.
          await this.send(information.data, (this.upper << 4) | (information.control & 15), information.address);
          continue;
        }
        throw new LocalizedError(tr("The watch did not acknowledge the sent frame."));
      }
    }
    throw new LocalizedError(tr("Too many IrLAP frames without acknowledgement."));
  }
  async primarySend(application = b(), controls = b()) {
    for (let i = 0; i < 12 && !this.txCredits; i++) await this.primaryExchange();
    if (!this.txCredits) throw new LocalizedError(tr("The watch is not granting TinyTP transmit credits."));
    this.txCredits--; const grant = this.rxCredits <= 6 ? 6 : 0; this.rxCredits += grant;
    await this.primaryExchange(concat(b(3, this.session, grant, controls.length), controls, application));
  }
  async primarySCEP() {
    for (let i = 0; i < 64; i++) {
      const stream = this.appBuffer; let length = null;
      if (stream.length >= 4) {
        if (starts(stream, b(0, 0x11)) || starts(stream, b(0, 0x30))) length = 4 + stream[3];
        else if (starts(stream, b(0, 0x20, 3))) length = stream[3] === 255 ? (stream.length >= 6 ? 6 + u16(stream, 4) : null) : 4 + stream[3];
        else throw new LocalizedError(tr("Invalid start of SCEP stream: {0}.", hex(stream.slice(0, 32))));
        if (length !== null && stream.length >= length) {
          const packet = stream.slice(0, length); this.appBuffer = stream.slice(length); return packet;
        }
      }
      await this.primaryExchange();
    }
    throw new LocalizedError(tr("No complete SCEP reply received."));
  }
  async openSender() {
    if (!this.connected) await this.openPrimary();
    await this.primarySend(b(), hx('000104'));
    await this.primarySend(b(), hx('10040000258011010320010c'));
    const info = concat(hx('1004'), this.primaryID, new Uint8Array(8), ascii('\x11fr:1\r\nid:WEB WQV\r\n'));
    await this.primarySend(concat(hx('0010000101'), b(info.length), info, hx('10020000')));
    const response = await this.primarySCEP();
    if (!starts(response, hx('001101')) || response.length < 22) throw new LocalizedError(tr("The watch rejected the IrTran-P connection."));
    this.primaryID = response.slice(6, 14); this.secondaryID = response.slice(14, 22);
  }
  async senderCommand(command) {
    const request = parseCommand(command), pdus = packSCEP(command); let sent = 0;
    const total = pdus.reduce((n, p) => n + p.length, 0);
    for (const pdu of pdus) for (let pos = 0; pos < pdu.length; pos += 380) {
      const part = pdu.slice(pos, pos + 380); await this.primarySend(part); sent += part.length;
      this.progress(tr("Sending to watch"), tr("{0} / {1} bytes", sent, total), sent / total);
    }
    const parts = [];
    while (true) {
      const packet = await this.primarySCEP();
      if (!starts(packet, b(0, 0x20, 3))) throw new LocalizedError(tr("Expected an IrTran-P command reply."));
      parts.push(packet); const offset = packet[3] === 255 ? 6 : 4;
      if (packet[offset + 1] & 0x80) {
        const response = parseCommand(unpackSCEP(concat(...parts)));
        if (response.id !== request.id || ![0x40, 0x80].includes(response.reply)) throw new LocalizedError(tr("The IrTran-P reply ID does not match."));
        return response;
      }
      if (parts.length > 4096) throw new LocalizedError(tr("The IrTran-P reply is too long."));
    }
  }
  async capabilities() {
    await this.openSender(); const capabilities = {};
    for (const [i, name] of ['RIMG', 'RINF', 'RCMD'].entries()) {
      const response = await this.senderCommand(queryCommand(name, 0x80 + i));
      capabilities[name] = Object.fromEntries(Object.entries(response.attributes).map(([k, v]) => [k, toHex(v)]));
    }
    await this.primarySend(hx('0030200100')); await this.disconnect(); return capabilities;
  }
  async upload(upf, filename) {
    checkWatchJPEG(jpegFromUPF(upf));
    await this.openSender();
    const response = await this.senderCommand(putCommand(upf, filename, { destination: this.secondaryID, source: this.primaryID }));
    if (response.reply !== 0x40 || !response.attributes.RPL0) throw new LocalizedError(tr("The watch rejected the image."));
    await this.primarySend(hx('0030200100')); await this.disconnect(); return text(response.attributes.RPL0).replace(/\0+$/, '');
  }
  async control(command) {
    if (!this.connected) await this.openPrimary();
    if (!this.isPrimary) throw new LocalizedError(tr("Start a new watch session to use remote controls."));
    if (!command.length || ![2, 3, 4, 5, 6, 7, 8, 9, 0x0c].includes(command[0])) throw new LocalizedError(tr("Unknown remote control command."));
    if (this.appBuffer.length) throw new LocalizedError(tr("Data remains from the previous reply. Reconnect to the watch."));
    const calendarBytes = this.calendarProfile.calendarBytes;
    if (command[0] === 8 && (command.length !== calendarBytes + 3 || u16(command, 1) !== calendarBytes)) throw new LocalizedError(tr('Choose a {0} calendar file.', this.calendarProfile.name));
    for (let pos = 0; pos < command.length; pos += 380) {
      await this.primarySend(command.slice(pos, pos + 380));
      if (command.length > 380) this.progress(tr("Write calendar"), tr("{0} / {1} bytes", Math.min(pos + 380, command.length), command.length), Math.min(pos + 380, command.length) / command.length);
    }
    const needed = command[0] === 9 ? calendarBytes + 3 : 1, deadline = performance.now() + 15000;
    while (this.appBuffer.length < needed && performance.now() < deadline) await this.primaryExchange();
    if (this.appBuffer.length < needed) throw new LocalizedError(tr("No complete remote control reply received."));
    const reply = this.appBuffer; this.appBuffer = b();
    this.log('control', tr("Command {0}, reply {1} bytes: {2}", command[0].toString(16).padStart(2, '0'), reply.length, hex(reply.slice(0, 20))));
    if (command[0] === 9) {
      if (reply[0] !== 0x0d || reply.length !== calendarBytes + 3 || u16(reply, 1) !== calendarBytes) throw new LocalizedError(tr("Invalid calendar size: {0}.", hex(reply.slice(0, 6))));
      return new (this.calendarProfile.colourCalendar ? ColourCalendar : HolidayCalendar)(reply.slice(3));
    }
    if (reply[0] !== 0x0d) throw new LocalizedError(tr("The watch did not acknowledge the command: {0}.", hex(reply)));
    return reply;
  }
  async quitRemote() {
    // WQV Color 2.2: PCRemote_QuitRemoteMode sends 0C and waits for 0D.
    // Ordinary link closure does not request a change of watch mode.
    await this.control(b(0x0c));
    await this.disconnect();
  }
  async stepPhotos(direction, count = 1) {
    if (!['forward', 'back'].includes(direction)) throw new LocalizedError(tr("Invalid browsing direction."));
    if (!Number.isInteger(count) || count < 1 || count > 5) throw new RangeError('Expected 1–5 photo steps.');
    for (let step = 0; step < count; step++) await this.control(b(direction === 'forward' ? 2 : 3));
  }
  async fastScroll(direction, { duration = 1000, stop = () => false } = {}) {
    if (!['forward', 'back'].includes(direction)) throw new LocalizedError(tr("Invalid browsing direction."));
    if (stop()) return false;
    await this.control(b(direction === 'forward' ? 4 : 5));
    const deadline = performance.now() + Math.min(30000, Math.max(100, duration));
    try {
      while (performance.now() < deadline && !stop()) { await this.primaryExchange(); await sleep(20); }
    } finally {
      if (this.connected && this.adapter.opened) await this.control(b(6));
    }
    return true;
  }
}
