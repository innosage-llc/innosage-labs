import { getItemAsync } from './credentialStore.web';

// An open tab can outlive the operation it originally displayed. Take the
// per-recording lock and compare its saved operation before starting any upload.
export function runRecordingSubmit(key: string, shownId: string | undefined, action: () => Promise<void>) {
  if (!navigator.locks) throw new Error('Transcription requires a browser with Web Locks. Open Recorder in a current browser.');
  return navigator.locks.request('recorder:' + key, { ifAvailable: true }, async lock => {
    if (!lock) return false;
    const saved = await getItemAsync(key);
    const storedId: unknown = saved?.startsWith('{') ? JSON.parse(saved).id : saved ?? undefined;
    if (storedId !== shownId) return false;
    await action();
    return true;
  });
}
