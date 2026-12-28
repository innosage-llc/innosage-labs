export { getItemAsync, setItemAsync, deleteItemAsync } from 'expo-secure-store';

// Android-only dispatch proof is unavailable on other platforms.
export async function confirmSpeakerState(_keys: string[]) { return false; }
