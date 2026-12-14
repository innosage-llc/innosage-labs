import type { AudioStage } from './subtitleVideo';
import { transaction } from './browserDatabase.web';

type Run<T> = (stage: AudioStage) => Promise<T>;
type Ready = (file: Blob) => void;

// File slices backed by a temporary filesystem path can become unreadable even
// after IndexedDB commits if the path is removed. Stage immutable Blobs instead.
// Reassemble Blob references (including later header patches), not JS bytes.
// Staging keys are never visible to the Library or transcription paths.
async function withChunks<T>(id: string, ready: Ready, run: Run<T>) {
  const prefix = 'recorder:import-stage:' + id + ':';
  const range = IDBKeyRange.bound(prefix, prefix + '\uffff');
  const clear = () => transaction('settings', 'readwrite', store => store.delete(range));
  await clear();
  let count = 0;
  try {
    return await run({
      async write(position, data) {
        const part = { position, data: new Blob([data]) };
        await transaction('settings', 'readwrite', store => store.add(part, prefix + String(count++).padStart(16, '0')));
      },
      async finish(size) {
        const parts: { position: number; data: Blob }[] =
          await transaction('settings', 'readonly', store => store.getAll(range));
        if (parts.length !== count) throw new Error('Missing audio data.');
        // Normal writes append; only header patches need to split a Blob.
        // Avoid rebuilding a growing list of parts for every single chunk.
        let blobs: Blob[] = [];
        let length = 0;
        for (const { position, data } of parts) {
          if (position > length) throw new Error('Incomplete audio data.');
          if (position === length) blobs.push(data);
          else {
            const previous = new Blob(blobs);
            blobs = [previous.slice(0, position), data, previous.slice(position + data.size)];
          }
          length = Math.max(length, position + data.size);
        }
        if (length !== size || !size) throw new Error('Incomplete audio.');
        ready(new Blob(blobs, { type: 'audio/mp4' }));
      },
    });
  } finally { await clear().catch(() => {}); }
}

// Hold the lock through decode AND the IndexedDB commit. A new tab can then
// reclaim an interrupted stage, never another active writer's private chunks.
export function withBrowserAudioStage<T>(ready: Ready, run: Run<T>, signal: AbortSignal): Promise<T> {
  return navigator.locks
    ? navigator.locks.request('recorder:import-stage', { signal }, () => withChunks('import-v1', ready, run))
    : withChunks(crypto.randomUUID(), ready, run);
}
