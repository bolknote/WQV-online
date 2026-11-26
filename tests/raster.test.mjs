import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { imageFromFile, prepareRaster } from '../dist/images.mjs';

const jpeg = readFileSync(new URL('./fixtures/restart-row.jpg', import.meta.url));
const tooLarge = { message: 'The image is too large. Resize it before importing.' };
const unreadable = { message: 'The browser could not open this image. Use JPEG, PNG or WebP.' };

function pngHeader(width, height) {
  const header = Buffer.alloc(33);
  Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(header);
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  return header;
}

function webpChunk(type, data) {
  const bytes = Buffer.alloc(20 + data.length + data.length % 2);
  bytes.write('RIFF');
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WEBP' + type, 8);
  bytes.writeUInt32LE(data.length, 16);
  data.copy(bytes, 20);
  return bytes;
}

function stubGlobal(t, name, value) {
  const original = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, name, original);
    else delete globalThis[name];
  });
}

test('oversized rasters are rejected on header dimensions before native decoding, irrespective of MIME type', async t => {
  const decode = t.mock.fn(() => { throw Error('unexpected pixel decode'); });
  stubGlobal(t, 'createImageBitmap', decode);
  const baseline = Buffer.from(jpeg);
  const sof = baseline.indexOf(Buffer.from([0xff, 0xc0]));
  assert.ok(sof > 0);
  baseline.writeUInt16BE(10000, sof + 5);
  baseline.writeUInt16BE(10001, sof + 7);
  const progressive = Buffer.from(baseline);
  progressive[sof + 1] = 0xc2;

  const vp8 = Buffer.alloc(10), vp8l = Buffer.alloc(5), vp8x = Buffer.alloc(10);
  vp8.set([0x9d, 1, 0x2a], 3);
  vp8.writeUInt16LE(10001, 6);
  vp8.writeUInt16LE(10000, 8);
  vp8l[0] = 0x2f;
  vp8l.writeUInt32LE(10000 + 9999 * 0x4000, 1);
  vp8x.writeUIntLE(10000, 4, 3);
  vp8x.writeUIntLE(9999, 7, 3);
  const bmp = Buffer.alloc(54);
  bmp.write('BM');
  bmp.writeUInt32LE(40, 14);
  bmp.writeInt32LE(10001, 18);
  bmp.writeInt32LE(-10000, 22);
  const gif = Buffer.from('474946383961010001000000002c000000000000000000', 'hex');
  gif.writeUInt16LE(10001, 18);
  gif.writeUInt16LE(10000, 20);
  const avif = readFileSync(new URL('./fixtures/raster-sequence.avif', import.meta.url));
  const sequence = Buffer.from(avif);
  const entry = sequence.indexOf('av01', sequence.indexOf('stsd'));
  assert.ok(entry > 0);
  sequence.writeUInt16BE(10001, entry + 28);
  sequence.writeUInt16BE(10000, entry + 30);
  const extent = avif.indexOf('ispe');
  assert.ok(extent > 0);
  avif.writeUInt32BE(10001, extent + 8);
  avif.writeUInt32BE(10000, extent + 12);
  const tiff = Buffer.from('49492a0008000000020000010400010000001127000001010400010000001027000000000000', 'hex');
  for (const bytes of [pngHeader(10001, 10000), baseline, progressive, webpChunk('VP8 ', vp8),
    webpChunk('VP8L', vp8l), webpChunk('VP8X', vp8x), gif, bmp, avif, sequence, tiff]) {
    await assert.rejects(imageFromFile(new File([bytes], 'import.jpg', { type: 'image/jpeg' })), tooLarge);
  }
  assert.equal(decode.mock.callCount(), 0);
});

test('the exact pixel limit is accepted and only the watch-sized canvas is drawn', async t => {
  const close = t.mock.fn(), bitmap = { width: 10000, height: 10000, close };
  const decode = t.mock.fn(async () => bitmap);
  stubGlobal(t, 'createImageBitmap', decode);
  const canvases = [], drawImage = t.mock.fn();
  stubGlobal(t, 'document', { createElement(tag) {
    assert.equal(tag, 'canvas');
    const canvas = {
      getContext: () => ({ fillRect() {}, translate() {}, rotate() {}, scale() {}, drawImage }),
      toBlob: callback => callback(new Blob([jpeg])),
    };
    canvases.push(canvas);
    return canvas;
  } });
  const photo = await imageFromFile(new File([pngHeader(10000, 10000)], 'boundary.png'));
  assert.equal(photo.width, 176);
  assert.deepEqual(canvases.map(({ width, height }) => [width, height]), [[176, 144]]);
  assert.equal(drawImage.mock.calls[0].arguments[0], bitmap);
  assert.equal(decode.mock.callCount(), 1);
  assert.equal(close.mock.callCount(), 1);
});

test('unreadable headers stop before decoding and an inconsistent decoded bitmap is closed', async t => {
  const close = t.mock.fn();
  const decode = t.mock.fn(async () => ({ width: 10001, height: 10000, close }));
  stubGlobal(t, 'createImageBitmap', decode);
  for (const bytes of [pngHeader(0, 1), pngHeader(1, 1).subarray(0, 24), Buffer.from([0xff, 0xd8, 0xff, 0xe1, 1, 0]), Buffer.from('not an image')]) {
    await assert.rejects(prepareRaster(new Blob([bytes])), unreadable);
  }
  assert.equal(decode.mock.callCount(), 0);
  await assert.rejects(prepareRaster(new Blob([pngHeader(1, 1)])), tooLarge);
  assert.equal(close.mock.callCount(), 1);
});
