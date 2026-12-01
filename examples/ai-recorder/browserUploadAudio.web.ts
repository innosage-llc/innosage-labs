// Recorder's public routes accept M4A. Repackage an older WebM/Opus recording
// locally, keeping its compressed audio samples and the original Library file.
export async function browserUploadAudio(source: Blob) {
  if (source.type.startsWith('audio/mp4') || source.type.startsWith('audio/m4a')) return source;
  const { Input, BlobSource, WEBM, OGG, Output, Mp4OutputFormat, BufferTarget, Conversion } = await import('mediabunny');
  const input = new Input({ source: new BlobSource(source), formats: [WEBM, OGG] });
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track || await track.getCodec() !== 'opus' || (await input.getVideoTracks()).length) {
      throw new Error('This recording could not be prepared for transcription. Import an audio-only M4A in Library.');
    }
    const target = new BufferTarget();
    const output = new Output({ format: new Mp4OutputFormat(), target });
    const conversion = await Conversion.init({ input, output, tracks: 'primary', audio: { codec: 'opus' }, tags: { creationTime: null } });
    if (!conversion.isValid) throw new Error('This browser could not prepare the recording for transcription. Import an M4A in Library.');
    await conversion.execute();
    if (!target.buffer?.byteLength) throw new Error('The recording contains no usable audio.');
    return new Blob([target.buffer], { type: 'audio/mp4' });
  } finally { input.dispose(); }
}
