import { jpegHeaderSegments, starts, u16, u32 } from './formats.mjs';
import { LocalizedError, tr } from './i18n.mjs';

export const unreadableRaster = () => new LocalizedError(tr('The browser could not open this image. Use JPEG, PNG or WebP.'));

export function checkRasterSize(width, height) {
  if (!(width > 0 && height > 0)) throw unreadableRaster();
  if (width * height > 100_000_000) throw new LocalizedError(tr('The image is too large. Resize it before importing.'));
}

const tag = (bytes, offset) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
const le24 = (bytes, offset) => bytes[offset] + (bytes[offset + 1] << 8) + (bytes[offset + 2] << 16);

function* boxes(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let pos = 0; pos < bytes.length;) {
    const remaining = bytes.length - pos;
    if (remaining < 8) throw unreadableRaster();
    const type = tag(bytes, pos + 4);
    let size = view.getUint32(pos), header = 8;
    if (size === 1) {
      if (remaining < 16) throw unreadableRaster();
      size = Number(view.getBigUint64(pos + 8));
      header = 16;
    } else if (size === 0) size = remaining;
    if (size < header || size > remaining) throw unreadableRaster();
    yield { type, data: bytes.subarray(pos + header, pos + size) };
    pos += size;
  }
}

function* boxPath(bytes, [name, ...rest]) {
  for (const { type, data } of boxes(bytes)) {
    if (type !== name) continue;
    if (rest.length) yield* boxPath(type === 'meta' ? data.subarray(4) : data, rest);
    else yield data;
  }
}

function checkImageContainer(bytes) {
  // Check the coded extents before any clean-aperture crop. Image sequences
  // can carry the dimensions in a visual sample entry without a primary item.
  let found = false;
  for (const data of boxPath(bytes, ['meta', 'iprp', 'ipco', 'ispe'])) {
    if (data.length < 12) throw unreadableRaster();
    checkRasterSize(u32(data, 4), u32(data, 8));
    found = true;
  }
  for (const table of boxPath(bytes, ['moov', 'trak', 'mdia', 'minf', 'stbl', 'stsd'])) {
    for (const { type, data } of boxes(table.subarray(8))) {
      if (!['av01', 'hvc1', 'hev1', 'avc1'].includes(type)) continue;
      if (data.length < 28) throw unreadableRaster();
      checkRasterSize(u16(data, 24), u16(data, 26));
      found = true;
    }
  }
  return found;
}

function checkGIF(bytes, view) {
  if (bytes.length < 13) throw unreadableRaster();
  const width = view.getUint16(6, true), height = view.getUint16(8, true);
  if (width && height) checkRasterSize(width, height);
  const flags = bytes[10];
  let pos = 13 + ((flags & 0x80) ? 3 * (2 << (flags & 7)) : 0);
  // Skip extension sub-blocks to the first image descriptor. Some readers
  // expand an undersized logical screen to fit the first frame.
  while (bytes[pos] === 0x21) {
    pos += 2;
    while (bytes[pos]) pos += 1 + bytes[pos];
    pos++;
  }
  if (bytes[pos] !== 0x2c || pos + 10 > bytes.length) throw unreadableRaster();
  const right = view.getUint16(pos + 1, true) + view.getUint16(pos + 5, true);
  const bottom = view.getUint16(pos + 3, true) + view.getUint16(pos + 7, true);
  checkRasterSize(Math.max(width, right), Math.max(height, bottom));
}

function checkWebP(bytes, view) {
  const limit = 8 + view.getUint32(4, true);
  if (limit > bytes.length) throw unreadableRaster();
  let foundSize = false;
  for (let p = 12; p + 8 <= limit;) {
    const kind = tag(bytes, p), size = view.getUint32(p + 4, true), data = p + 8;
    if (data + size > limit) throw unreadableRaster();
    if (kind === 'VP8X' || kind === 'ANMF') {
      const offset = kind === 'VP8X' ? 4 : 6;
      if (size < (kind === 'VP8X' ? 10 : 16)) throw unreadableRaster();
      checkRasterSize(1 + le24(bytes, data + offset), 1 + le24(bytes, data + offset + 3));
      foundSize = true;
    } else if (kind === 'VP8L') {
      if (size < 5 || bytes[data] !== 0x2f) throw unreadableRaster();
      const bits = view.getUint32(data + 1, true);
      checkRasterSize(1 + (bits & 0x3fff), 1 + ((bits >>> 14) & 0x3fff));
      foundSize = true;
    } else if (kind === 'VP8 ') {
      if (size < 10 || !starts(bytes.subarray(data + 3), [0x9d, 0x01, 0x2a])) throw unreadableRaster();
      checkRasterSize(view.getUint16(data + 6, true) & 0x3fff, view.getUint16(data + 8, true) & 0x3fff);
      foundSize = true;
    }
    p = data + size + (size % 2);
  }
  if (!foundSize) throw unreadableRaster();
}

export async function checkEncodedRaster(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (starts(bytes, [0xff, 0xd8])) {
    let foundFrame = false;
    for (const { marker, data } of jpegHeaderSegments(bytes)) {
      if (marker < 0xc0 || marker > 0xcf || [0xc4, 0xc8, 0xcc].includes(marker)) continue;
      if (data.length < 6 || data.length !== 6 + 3 * data[5]) throw unreadableRaster();
      checkRasterSize(u16(data, 3), u16(data, 1));
      foundFrame = true;
    }
    if (!foundFrame) throw unreadableRaster();
    return;
  }
  if (starts(bytes, [137, 80, 78, 71, 13, 10, 26, 10])) {
    const header = tag(bytes, 12) === 'CgBI' ? 20 + u32(bytes, 8) : 8;
    if (bytes.length < header + 25 || u32(bytes, header) !== 13 || tag(bytes, header + 4) !== 'IHDR') throw unreadableRaster();
    return checkRasterSize(u32(bytes, header + 8), u32(bytes, header + 12));
  }
  if (tag(bytes, 0) === 'RIFF' && tag(bytes, 8) === 'WEBP') return checkWebP(bytes, view);
  if (tag(bytes, 0) === 'GIF8' && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) return checkGIF(bytes, view);
  if (starts(bytes, [0x42, 0x4d])) {
    if (bytes.length < 26) throw unreadableRaster();
    const dibSize = view.getUint32(14, true);
    if (dibSize === 12) return checkRasterSize(view.getUint16(18, true), view.getUint16(20, true));
    if (dibSize < 16 || dibSize > bytes.length - 14) throw unreadableRaster();
    return checkRasterSize(view.getInt32(18, true), Math.abs(view.getInt32(22, true)));
  }
  if (tag(bytes, 4) === 'ftyp' && checkImageContainer(bytes)) return;
  // Keep less common image/* imports (such as TIFF, ICO and JPEG XL) without
  // handing the file to a native pixel decoder just to discover its size.
  const { imageSize } = await import('./vendor/image-size.mjs');
  let size;
  try { size = imageSize(bytes); }
  catch { throw unreadableRaster(); }
  checkRasterSize(size.width, size.height);
  for (const frame of size.images ?? []) checkRasterSize(frame.width, frame.height);
}
