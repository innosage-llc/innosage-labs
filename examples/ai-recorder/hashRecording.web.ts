import { sha256 } from '@noble/hashes/sha2.js';
export async function hashRecording(file: Blob, signal?: AbortSignal) {
  const digest = sha256.create();
  const block = 1024 * 1024;
  for (let start = 0; start < file.size; start += block) {
    signal?.throwIfAborted();
    digest.update(new Uint8Array(await file.slice(start, start + block).arrayBuffer()));
  }
  return Array.from(digest.digest(), value => value.toString(16).padStart(2, '0')).join('');
}
