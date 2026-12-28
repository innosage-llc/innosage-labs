import { requireNativeModule } from 'expo';

export { getItemAsync, setItemAsync, deleteItemAsync } from 'expo-secure-store';

export async function confirmSpeakerState(keys: string[]) {
  return requireNativeModule<{
    confirmSpeakerState(keys: string[]): Promise<boolean>;
  }>('RecorderUpload').confirmSpeakerState(keys);
}

export async function speakerAttempt(digest: string, action: string) {
  return requireNativeModule<{
    speakerAttempt(digest: string, action: string): Promise<boolean>;
  }>('RecorderUpload').speakerAttempt(digest, action);
}
