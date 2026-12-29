import { requireNativeModule } from 'expo';
import { getItemAsync } from 'expo-secure-store';

export { getItemAsync, setItemAsync, deleteItemAsync } from 'expo-secure-store';

export async function confirmSpeakerState(keys: string[], purpose = 'verify') {
  return requireNativeModule<{
    confirmSpeakerState(keys: string[], purpose: string): Promise<boolean>;
  }>('RecorderUpload').confirmSpeakerState(keys, purpose);
}

function archive() {
  return requireNativeModule<{
    speakerArchive(pointer: string, receipt: string, forget: boolean): Promise<boolean>;
  }>('RecorderUpload');
}

export async function restoreSpeakerState(pointer: string) {
  const current = await getItemAsync(pointer);
  let found: boolean;
  try {
    found = await archive().speakerArchive(pointer, '', false);
  } catch (error) {
    // A missing bridge must not hide an existing control-only status.
    if (current !== null) return;
    throw error;
  }
  if (!found) return;
  const saved = JSON.parse(await getItemAsync(pointer) ?? 'null');
  if (saved?.lane !== 'pro' || !saved.identifySpeakers || !saved.uploadKeyDigest || !saved.id)
    throw new Error('Reopen this recording to check the saved request.');
  const receipt = 'pro.session.' + pointer.slice('transcription.'.length) + '.' + saved.id;
  await archive().speakerArchive(pointer, receipt, false);
}

export async function forgetSpeakerState(pointer: string, receipt = '') {
  await archive().speakerArchive(pointer, receipt, true);
}

export async function speakerAttempt(digest: string, action: string) {
  return requireNativeModule<{
    speakerAttempt(digest: string, action: string): Promise<boolean>;
  }>('RecorderUpload').speakerAttempt(digest, action);
}

export async function speakerTurn(digest: string, acquire: boolean) {
  return requireNativeModule<{
    speakerTurn(digest: string, acquire: boolean): Promise<boolean>;
  }>('RecorderUpload').speakerTurn(digest, acquire);
}
