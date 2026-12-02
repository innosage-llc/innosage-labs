import { File } from 'expo-file-system';
export { File };

export async function openRecordingFile(uri: string) { return new File(uri); }
