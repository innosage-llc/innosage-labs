import { movieTarget } from './smallerVideo.web';
import type { VideoSources } from './meetingLibrary.web';

type Source = { content: Blob; videos?: VideoSources };

// Use the saved mix for both the audio and video exports. In particular, a
// camera pause can have uninterrupted sound and a sparse run of black frames.
export async function joinRecording(takes: Source[]) {
  const { Input, BlobSource, ALL_FORMATS, StreamTarget, Output, Mp4OutputFormat, WebMOutputFormat,
    AudioSampleSink, AudioSampleSource, CanvasSink, CanvasSource, Quality, canEncodeAudio, canEncodeVideo } =
    await import('mediabunny');
  const input = (blob: Blob) => new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
  const clocks = await Promise.all(takes.map(async take => {
    const media = input(take.videos?.camera ?? take.content);
    try {
      const duration = await media.computeDuration();
      if (!Number.isFinite(duration) || duration <= 0) throw new Error('Unreadable recording.');
      return Math.round(duration * 1000);
    } finally { media.dispose(); }
  }));
  const hasVideo = !!takes[0].videos;
  const mp4 = await canEncodeAudio('aac') && (!hasVideo || await canEncodeVideo('avc'));
  async function render(view?: keyof VideoSources) {
    const type = (view ? 'video/' : 'audio/') + (mp4 ? 'mp4' : 'webm');
    const controller = new AbortController();
    const target = movieTarget(controller.signal, type);
    const output = new Output({
      format: mp4 ? new Mp4OutputFormat() : new WebMOutputFormat(),
      target: new StreamTarget(target.stream, { chunked: true, chunkSize: 1024 * 1024 }),
    });
    const audio = new AudioSampleSource({ codec: mp4 ? 'aac' : 'opus', quality: new Quality({ bitrate: 128000 }),
      transform: { numberOfChannels: 2, sampleRate: 48000 } });
    output.addAudioTrack(audio);
    const canvas = document.createElement('canvas');
    let video: InstanceType<typeof CanvasSource> | undefined;
    if (view) {
      const first = input(takes[0].videos![view]!);
      try {
        const track = await first.getPrimaryVideoTrack();
        if (!track) throw new Error('Missing video.');
        canvas.width = Math.ceil(await track.getDisplayWidth() / 2) * 2;
        canvas.height = Math.ceil(await track.getDisplayHeight() / 2) * 2;
      } finally { first.dispose(); }
      video = new CanvasSource(canvas, { codec: mp4 ? 'avc' : 'vp8', quality: new Quality({ bitrate: 4000000 }),
        keyFrameInterval: 2 });
      output.addVideoTrack(video);
    }
    let cursor = 0;
    try {
      await output.start();
      for (const [i, take] of takes.entries()) {
        const span = clocks[i] / 1000;
        const sound = input(take.content);
        const image = view ? input(take.videos![view]!) : undefined;
        async function writeAudio() {
          const track = await sound.getPrimaryAudioTrack();
          if (!track) throw new Error('Missing audio.');
          const first = await track.getFirstTimestamp();
          for await (const sample of new AudioSampleSink(track).samples()) {
            try {
              const relative = sample.timestamp - first;
              if (relative >= span) break;
              sample.setTimestamp(cursor + Math.max(0, relative));
              await audio.add(sample);
            } finally { sample.close(); }
          }
        }
        async function writeVideo() {
          if (!image || !video) return;
          const track = await image.getPrimaryVideoTrack();
          if (!track) throw new Error('Missing video.');
          const sink = new CanvasSink(track, { width: canvas.width, height: canvas.height, fit: 'contain' });
          const paint = canvas.getContext('2d', { alpha: false })!;
          const first = await track.getFirstTimestamp();
          for await (const frame of sink.canvases()) {
            const local = Math.max(0, frame.timestamp - first);
            if (local >= span) break;
            paint.drawImage(frame.canvas, 0, 0);
            await video.add(cursor + local, Math.min(frame.duration, span - local));
          }
        }
        try { await Promise.all([writeAudio(), writeVideo()]); }
        finally { sound.dispose(); image?.dispose(); }
        cursor += span;
      }
      audio.close();
      video?.close();
      await output.finalize();
    } catch (error) {
      controller.abort();
      await output.cancel().catch(() => {});
      throw error;
    }
    const blob = target.result();
    const check = input(blob);
    try {
      if (!await check.getPrimaryAudioTrack() || (view && !await check.getPrimaryVideoTrack())
        || Math.abs(await check.computeDuration() - cursor) > 0.2) throw new Error('Incomplete export.');
      return blob;
    } finally { check.dispose(); }
  }
  const content = await render();
  const videos = hasVideo ? { camera: await render('camera'),
    screen: takes[0].videos?.screen ? await render('screen') : undefined } : undefined;
  return { content, videos, clocks };
}
