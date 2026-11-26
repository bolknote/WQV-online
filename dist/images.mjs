import { tr, LocalizedError } from './i18n.mjs';
import { LIMIT, checkWatchJPEG, makeUPF, jpegFromUPF, loadArchive, sha256, packSCEP, putCommand, toHex } from './formats.mjs';
import { normalizeWatchJPEG } from './jpeg.mjs';
import { swanImage, swanArchiveRecord } from './swan-watch-images.mjs';
import { watchPhotoDetails } from './wqv3-photo-details.mjs';
import { checkEncodedRaster, checkRasterSize, unreadableRaster } from './raster-dimensions.mjs';

// WQV-3 exports its 24-byte caption followed by five date bytes in APP2.
// Other APP2 formats (e.g. ICC profiles) are not watch captions.
export function watchCaption(jpeg) {
  return watchPhotoDetails(jpeg).caption;
}

export const photoName = image => image.watchCaption || image.filename?.replace(/\.[^.]+$/, '') || image.name;
export const photoFilename = image => image.filename || image.archive?.filename || image.name;

export async function readableImage(image) {
  const normalized = normalizeWatchJPEG(image.jpeg);
  return { ...image, previewJPEG: normalized.changed ? normalized.jpeg : null,
    originalJPEGsha256: await sha256(image.jpeg), watchCaption: watchCaption(image.jpeg),
    jpegSHA256: await sha256(normalized.jpeg), jpegRepaired: normalized.repaired };
}

// A received/imported file is an album entry, even if another entry has the
// same JPEG. Keep checksums separate from identity. Reopening stored entries
// uses readableImage directly so their IDs (including legacy IDs) stay stable.
export async function newAlbumImage(image) {
  return readableImage({ ...image, id: crypto.randomUUID() });
}

function checkImportSize(blob) {
  if (blob.size > 32 * 1024 * 1024) throw new LocalizedError(tr("Choose a file smaller than 32 MB to import."));
}

export async function prepareRaster(blob, options = {}) {
  checkImportSize(blob);
  return rasterJPEG(blob, new Uint8Array(await blob.arrayBuffer()), options);
}

async function rasterJPEG(blob, encoded, { fit = 'cover', quality = 0.7, rotate = 0 }) {
  await checkEncodedRaster(encoded);
  let bitmap;
  try { bitmap = await createImageBitmap(blob); }
  catch { throw unreadableRaster(); }
  try {
    const { width, height } = bitmap;
    checkRasterSize(width, height);
    const canvas = document.createElement('canvas'); canvas.width = 176; canvas.height = 144;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new LocalizedError(tr("Could not prepare the JPEG."));
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    const swapped = rotate % 180 !== 0;
    const scaleX = canvas.width / (swapped ? height : width);
    const scaleY = canvas.height / (swapped ? width : height);
    const scale = fit === 'contain' ? Math.min(scaleX, scaleY) : Math.max(scaleX, scaleY);
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate(rotate * Math.PI / 180);
    ctx.scale(scale, scale);
    ctx.drawImage(bitmap, -width / 2, -height / 2);
    const blobJPEG = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', Math.min(0.85, Math.max(0.3, quality))));
    if (!blobJPEG) throw new LocalizedError(tr("Could not prepare the JPEG."));
    const jpeg = new Uint8Array(await blobJPEG.arrayBuffer()); checkWatchJPEG(jpeg); return normalizeWatchJPEG(jpeg).jpeg;
  } finally { bitmap.close(); }
}
export async function imageFromFile(file, options = {}) {
  checkImportSize(file);
  const extension = file.name.toLowerCase().split('.').at(-1);
  let upf, jpeg, archive = null;
  if (extension === 'bin') return swanImage(new Uint8Array(await file.arrayBuffer()), { filename: file.name, source: 'import', model: options.model ?? 3 });
  if (extension === 'wqv') {
    if (file.size > LIMIT * 3) throw new LocalizedError(tr("The WQV archive is too large."));
    try { archive = JSON.parse(await file.text()); } catch { throw new LocalizedError(tr("Invalid WQV archive file.")); }
    if (archive.sourceProtocol === 'swan') return swanImage(await swanArchiveRecord(archive), { filename: archive.filename || file.name, source: 'import', model: archive.model ?? options.model ?? 3 });
    upf = await loadArchive(archive); jpeg = jpegFromUPF(upf);
  } else if (extension === 'upf') {
    if (file.size > LIMIT) throw new LocalizedError(tr("The UPF file is too large."));
    upf = new Uint8Array(await file.arrayBuffer()); jpeg = jpegFromUPF(upf); checkWatchJPEG(jpeg);
  } else {
    const original = new Uint8Array(await file.arrayBuffer());
    let compatible = true;
    try { checkWatchJPEG(original); } catch { compatible = false; }
    jpeg = compatible ? normalizeWatchJPEG(original).jpeg : await rasterJPEG(file, original, options);
    upf = makeUPF(jpeg);
  }
  const id = await sha256(jpeg), filename = extension === 'wqv' ? archive.filename || file.name : file.name;
  const name = filename.replace(/\.[^.]+$/, '');
  if (!archive) archive = { format: 'casio-wqv-transfer-v1', model: options.model ?? 3, filename: 'MC000001.UPF', jpeg_sha256: id,
    dimensions: [176, 144], packets: packSCEP(putCommand(upf, 'MC000001.UPF')).map(toHex) };
  return { id, name, filename,
    jpeg, upf, archive, width: 176, height: 144, source: 'import', receivedAt: new Date().toISOString() };
}
export class LocalStore {
  constructor({ name = 'casio-wqv-webusb' } = {}) { this.name = name; }
  async open() {
    this.db = await new Promise((resolve, reject) => {
      const request = indexedDB.open(this.name, 1);
      request.onupgradeneeded = () => { request.result.createObjectStore('images', { keyPath: 'id' }); request.result.createObjectStore('settings'); };
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
    }); return this;
  }
  async request(store, mode, action) {
    if (!this.db) throw new LocalizedError(tr("Browser storage is unavailable. Export your files before closing this tab."));
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(store, mode), request = action(tx.objectStore(store)); let value;
      request.onsuccess = () => { value = request.result; }; request.onerror = () => reject(request.error);
      tx.oncomplete = () => resolve(value); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error || new LocalizedError(tr("The storage write was interrupted.")));
    });
  }
  images() { return this.request('images', 'readonly', s => s.getAll()); }
  saveImage(image) { return this.request('images', 'readwrite', s => s.put(image)); }
  removeImage(id) { return this.request('images', 'readwrite', s => s.delete(id)); }
  get(key) { return this.request('settings', 'readonly', s => s.get(key)); }
  set(key, value) { return this.request('settings', 'readwrite', s => s.put(value, key)); }
}
