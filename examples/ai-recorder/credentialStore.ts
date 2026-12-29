export { getItemAsync, setItemAsync, deleteItemAsync } from 'expo-secure-store';

// Android-only dispatch proof is unavailable on other platforms.
export async function confirmSpeakerState(_keys: string[]) { return false; }
export async function restoreSpeakerState(_pointer: string) {}
export async function forgetSpeakerState(_pointer: string, _receipt?: string) {}
