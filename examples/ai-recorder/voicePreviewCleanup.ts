import { File, Directory, Paths } from 'expo-file-system';

export function discardExcerpt(uri: string) {
  const directory = new Directory(Paths.cache, 'RecorderVoicePreviews');
  if (uri.startsWith(directory.uri.replace(/\/$/, '') + '/') && /^[a-f0-9-]{36}\.wav$/i.test(uri.split('/').at(-1) ?? '')) {
    const file = new File(uri);
    if (file.parentDirectory.uri === directory.uri && file.exists) file.delete();
  }
}
