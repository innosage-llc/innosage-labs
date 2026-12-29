// Released tabs delete the owner and the owner+'.' range. Keep the session ID
// stable for transcripts and timeline references, but scope its storage here.
export const sessionPrefix = (owner: string) => owner + '.session.';
export const sourceKey = (owner: string, id: string) => sessionPrefix(owner) + id;
export const keyRange = (name: string) => IDBKeyRange.bound(name + '.', name + '.\uffff');
const sourceName = /^(?:Recording|Import)-\d+-[a-zA-Z0-9-]+\.(?:m4a|webm|ogg)$/;

export function storedSource(keys: IDBValidKey[], id: string) {
  const suffix = '.session.' + id;
  const matches = keys.filter((key): key is string => typeof key === 'string' &&
    (key === id || (key.endsWith(suffix) && sourceName.test(key.slice(0, -suffix.length)))));
  if (matches.length > 1) throw new Error('Ambiguous recording.');
  return matches[0];
}

// Reuse the legacy per-owner settings range. Only the lookup key changes.
// The authenticated data and the recording's operation ID remain identical.
export function sessionSetting(owner: string, logicalName: string) {
  return 'value:pro.session.' + owner + '.session.' + logicalName;
}

export function transferSettings(settings: IDBObjectStore, id: string, owner?: string) {
  const move = (key: string, value: unknown) => {
    if (owner) settings.add(value, sessionSetting(owner, key.slice('value:'.length)));
    settings.delete(key);
  };
  const name = 'value:transcription.' + id;
  const transcribe = settings.get(name);
  transcribe.onsuccess = () => {
    if (transcribe.result !== undefined) move(name, transcribe.result);
  };
  const sessions = settings.openCursor(keyRange('value:pro.session.' + id));
  sessions.onsuccess = () => {
    const cursor = sessions.result;
    if (cursor) { move(String(cursor.key), cursor.value); cursor.continue(); }
  };
}
