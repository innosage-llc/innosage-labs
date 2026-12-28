import * as SecureStore from './credentialStore';

// A screen can unmount before a native transfer settles. Never queue a
// second confirmation to run against whatever operation exists afterwards.
const activeRecordings = new Set<string>();
export async function runRecordingSubmit(key: string, shownId: string | undefined, action: () => Promise<void>) {
  if (activeRecordings.has(key)) return false;
  activeRecordings.add(key);
  try {
    const raw = await SecureStore.getItemAsync(key);
    const saved = raw?.startsWith('{') ? JSON.parse(raw)?.id : raw;
    if (raw === null ? shownId !== undefined : typeof saved !== 'string' || !saved || saved !== shownId)
      return false;
    await action();
    return true;
  } finally {
    activeRecordings.delete(key);
  }
}
