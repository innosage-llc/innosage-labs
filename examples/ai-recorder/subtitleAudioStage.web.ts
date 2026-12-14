import type { AudioStage } from './subtitleVideo';
import { transaction } from './browserDatabase.web';

type Run<T> = (stage: AudioStage) => Promise<T>;
type Ready = (file: Blob) => void;
const stages = 'recorder:import-stage:';
const rangeFor = (prefix: string) => IDBKeyRange.bound(prefix, prefix + '\uffff');

// An open, empty IndexedDB database acts as a per-attempt lease, even in
// browsers without Web Locks. Deleting that database is blocked while the
// owner is alive (including a suspended tab); a crash releases its connection.
// Never infer abandonment from a timeout or remove another writer's chunks.
function releaseLease(id: string): Promise<boolean> {
  return new Promise(resolve => {
    const request = indexedDB.deleteDatabase(stages + id);
    // A third tab can queue behind a blocked delete. In doubt skip cleanup;
    // the timer can never grant permission to delete staged data.
    const skip = setTimeout(() => resolve(false), 500);
    request.onblocked = request.onerror = () => { clearTimeout(skip); resolve(false); };
    request.onsuccess = () => { clearTimeout(skip); resolve(true); };
  });
}

async function reclaimInterruptedStages() {
  const keys = await transaction('settings', 'readonly', store => store.getAllKeys(rangeFor(stages)));
  const owners = new Set<string>();
  for (const key of keys) {
    const id = String(key).slice(stages.length).match(/^([a-f0-9-]{36}):\d{16}$/i)?.[1];
    if (id) owners.add(id);
  }
  for (const id of owners) {
    if (await releaseLease(id)) {
      await transaction('settings', 'readwrite', store => store.delete(rangeFor(stages + id + ':')));
    }
  }
}

// File slices backed by a temporary filesystem path can become unreadable even
// after IndexedDB commits if the path is removed. Stage immutable Blobs instead.
// Reassemble Blob references (including later header patches), not JS bytes.
// Staging keys are never visible to the Library or transcription paths.
async function withChunks<T>(id: string, ready: Ready, run: Run<T>) {
  const prefix = stages + id + ':';
  const range = rangeFor(prefix);
  const clear = () => transaction('settings', 'readwrite', store => store.delete(range));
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

export async function withBrowserAudioStage<T>(ready: Ready, run: Run<T>, signal: AbortSignal): Promise<T> {
  await reclaimInterruptedStages();
  signal.throwIfAborted();
  const id = crypto.randomUUID();
  const lease = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(stages + id);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    signal.throwIfAborted();
    return await withChunks(id, ready, run);
  } finally {
    lease.close();
    await releaseLease(id).catch(() => {});
  }
}
