// A native Recorder process owns its own action guard.
export async function runRecordingSubmit(_key: string, _shownId: string | undefined, action: () => Promise<void>) {
  await action();
  return true;
}
