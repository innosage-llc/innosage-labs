import { File } from 'expo-file-system';
export { File };

export async function openRecordingFile(uri: string, _browserOwner?: string) { return new File(uri); }
