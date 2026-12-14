const mediaErrors = [
  'Could not export audio. Check available storage and try again.',
  'This video uses an unsupported audio edit timeline.',
  'Choose a video up to 256 MiB.', 'This video has no audio track.',
  'Choose an MP4 or MOV with one AAC audio track.', 'The AAC track could not be read.',
  'The audio track is empty.', 'The extracted audio is too large. Choose a shorter video.',
  'The audio track exceeds the 512 MiB limit. Choose a shorter video.',
  'This video exceeds the 4-hour transcription limit.',
  'Choose a non-empty M4A, MP4 or MOV file.',
];

export function subtitleMediaMessage(error: unknown): string {
  return error instanceof Error && mediaErrors.includes(error.message)
    ? error.message : 'Could not read this media file. Choose a supported file and try again.';
}
