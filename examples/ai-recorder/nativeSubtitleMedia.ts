import { Directory, File, FileMode } from 'expo-file-system';
import { extractSubtitleAudio, maxVideoBytes } from './subtitleVideo';

const offsetFile = (audio: File) => new File(audio.parentDirectory, audio.name + '.subtitle-offset-ms');

export async function copySubtitleOffset(source: File, destination: File) {
  const from = offsetFile(source);
  if (!from.exists) return;
  const to = offsetFile(destination);
  try {
    await from.copy(to);
    return to;
  } catch (error) {
    if (to.exists) to.delete();
    throw error;
  }
}

/** The final M4A is the Library commit marker. Publish it after the label and timing. */
export async function importNativeSubtitleMedia(cached: File, label: string, directory: Directory, name: string) {
  if (!cached.exists || !cached.size || !/\.(m4a|mov|mp4)$/i.test(label)) {
    throw new Error('Choose a non-empty M4A, MP4 or MOV file.');
  }
  directory.create({ idempotent: true });
  const audio = new File(directory, name);
  const pending = new File(directory, name + '.pending');
  const title = new File(directory, name + '.name');
  const offset = offsetFile(audio);
  try {
    if (/\.m4a$/i.test(label)) {
      await cached.copy(pending);
    } else {
      if (cached.size > maxVideoBytes) throw new Error('Choose a video up to 256 MiB.');
      const { CustomSource } = await import('mediabunny');
      const source = new CustomSource({
        getSize: () => cached.size,
        read: (start, end) => {
          const handle = cached.open(FileMode.ReadOnly);
          try {
            handle.offset = start;
            return handle.readBytesSync(end - start);
          } finally { handle.close(); }
        },
        prefetchProfile: 'fileSystem',
      });
      const result = await extractSubtitleAudio(source, cached.size);
      await pending.write(new Uint8Array(result.buffer));
      await offset.write(String(result.offsetMs));
    }
    await title.write(label);
    await pending.move(audio);
  } catch (error) {
    for (const file of [pending, title, offset]) if (file.exists) file.delete();
    throw error;
  }
}
