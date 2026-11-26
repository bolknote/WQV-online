import { sourceDigest } from '../../driver-catalog.mjs';

async function fetchBytes(path) {
  const response = await fetch(new URL(path, import.meta.url));
  if (!response.ok) throw new Error(`Cannot load ${path} (HTTP ${response.status}).`);
  return response.arrayBuffer();
}

export async function openSourceCorpus(readBytes = fetchBytes) {
  const decoder = new TextDecoder();
  const readText = async path => decoder.decode(await readBytes(path));
  const manifest = JSON.parse(await readText('sources.json'));

  async function readSource(key) {
    const entry = manifest.files[key];
    if (!entry) throw new Error(`Unknown reference source ${key}.`);
    const bytes = await readBytes(entry.localPath);
    // The manifest hash covers the original file, including any UTF-8 BOM.
    const digest = await sourceDigest(bytes);
    if (digest !== entry.sha256) throw new Error(`SHA-256 mismatch for ${entry.path}.`);
    return decoder.decode(bytes);
  }

  return { manifest, readText, readSource };
}
