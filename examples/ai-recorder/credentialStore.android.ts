import { requireNativeModule } from 'expo';

export { getItemAsync, setItemAsync, deleteItemAsync } from 'expo-secure-store';

export function speakerAttempt(digest: string, action: 'begin' | 'check' | 'claim') {
  return requireNativeModule<{
    speakerAttempt(digest: string, action: string): Promise<boolean>;
  }>('RecorderUpload').speakerAttempt(digest, action);
}
