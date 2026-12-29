import { recorderDatabase, transaction } from './browserDatabase.web';
import { sessionSetting, storedSource } from './sessionKeys.web.ts';

const keyId = '@recorder-key';
let pending: Promise<CryptoKey> | undefined;

function browserKey() {
  if (!pending) pending = (async () => {
    const saved = await transaction('settings', 'readonly', store => store.get(keyId));
    if (saved) return saved as CryptoKey;
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    try {
      await transaction('settings', 'readwrite', store => store.add(key, keyId));
      return key;
    } catch (error) {
      const other = await transaction('settings', 'readonly', store => store.get(keyId));
      if (!other) throw error;
      return other as CryptoKey;
    }
  })().catch(error => { pending = undefined; throw error; });
  return pending;
}

// Main deletes the owner's settings range in the same transaction as its
// files. Resolve the physical key under that lock to prevent a stale write
// after deletion. Keep "name" unchanged for authentication and job identity.
async function setting<T>(name: string, mode: IDBTransactionMode,
  action: (store: IDBObjectStore, key: string) => IDBRequest<T>) {
  const id = /^(?:transcription|pro\.session)\.((?:Recording|Import)-\d+-[a-zA-Z0-9-]+\.(?:m4a|webm|ogg))(?=\.|$)/.exec(name)?.[1];
  if (!id) return transaction('settings', mode, store => action(store, 'value:' + name));
  const db = await recorderDatabase();
  return new Promise<T | undefined>((resolve, reject) => {
    const tx = db.transaction(['files', 'settings'], mode);
    const keys = tx.objectStore('files').getAllKeys();
    let request: IDBRequest<T> | undefined;
    keys.onsuccess = () => {
      try {
        const location = storedSource(keys.result, id);
        if (!location) {
          if (mode === 'readwrite') tx.abort();
          return;
        }
        const key = location === id ? 'value:' + name :
          sessionSetting(location.slice(0, -('.session.' + id).length), name);
        request = action(tx.objectStore('settings'), key);
      } catch { tx.abort(); }
    };
    tx.oncomplete = () => resolve(request?.result);
    tx.onabort = () => reject(tx.error ?? new Error('Recording removed. Reopen the Library.'));
  });
}

export async function getItemAsync(name: string): Promise<string | null> {
  const record = await setting(name, 'readonly', (store, key) => store.get(key));
  if (!record) return null;
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: record.iv, additionalData: new TextEncoder().encode(name) }, await browserKey(), record.ciphertext);
  return new TextDecoder().decode(plain);
}

export async function setItemAsync(name: string, value: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(name) }, await browserKey(), new TextEncoder().encode(value));
  await setting(name, 'readwrite', (store, key) => store.put({ iv, ciphertext }, key));
}

export async function deleteItemAsync(name: string) {
  await setting(name, 'readwrite', (store, key) => store.delete(key));
}
