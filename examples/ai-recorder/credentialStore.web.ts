import { transaction } from './browserDatabase.web';

export async function confirmSpeakerState(_keys: string[]) { return false; }
export async function restoreSpeakerState(_pointer: string) {}
export async function forgetSpeakerState(_pointer: string, _receipt?: string) {}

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

export async function getItemAsync(name: string): Promise<string | null> {
  const record = await transaction('settings', 'readonly', store => store.get('value:' + name));
  if (!record) return null;
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: record.iv, additionalData: new TextEncoder().encode(name) }, await browserKey(), record.ciphertext);
  return new TextDecoder().decode(plain);
}

export async function setItemAsync(name: string, value: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(name) }, await browserKey(), new TextEncoder().encode(value));
  await transaction('settings', 'readwrite', store => store.put({ iv, ciphertext }, 'value:' + name));
}

export async function deleteItemAsync(name: string) {
  await transaction('settings', 'readwrite', store => store.delete('value:' + name));
}
