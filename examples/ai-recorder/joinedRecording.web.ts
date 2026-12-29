import { movieTarget } from './smallerVideo.web';
import type { VideoSources } from './meetingLibrary.web';

type Source = { content: Blob; videos?: VideoSources };

// Use the saved mix for both the audio and video exports. In particular, a
// camera pause can have uninterrupted sound and a sparse run of black frames.
async function prepareRenderer(takes: Source[]) {
  const { Input, BlobSource, ALL_FORMATS, StreamTarget, Output, Mp4OutputFormat, WebMOutputFormat,
    AudioSample, AudioSampleSink, AudioSampleSource, CanvasSink, CanvasSource, Quality, canEncodeAudio, canEncodeVideo } =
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
  async function render(view?: keyof VideoSources, paired = false) {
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
        canvas.width = paired ? 1280 : Math.ceil(await track.getDisplayWidth() / 2) * 2;
        canvas.height = paired ? 720 : Math.ceil(await track.getDisplayHeight() / 2) * 2;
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
          // The encoder requires constant input parameters even when its
          // output transform specifies a format. A later microphone or an
          // imported first session can have a different channel count or rate.
          const sampleRate = await track.getSampleRate();
          const channels = await track.getNumberOfChannels();
          const limit = Math.round(span * sampleRate);
          const blockSize = 2 * sampleRate;
          let start = 0;
          let buffer: AudioBuffer | undefined;
          async function flush() {
            if (!buffer) return;
            const frames = Math.round(buffer.length * 48000 / sampleRate);
            const renderer = new OfflineAudioContext(2, frames, 48000);
            const source = renderer.createBufferSource();
            source.buffer = buffer;
            source.connect(renderer.destination);
            source.start();
            const normalized = await renderer.startRendering();
            const samples = AudioSample.fromAudioBuffer(normalized, cursor + start / sampleRate);
            try { for (const converted of samples) await audio.add(converted); }
            finally { for (const converted of samples) converted.close(); }
            buffer = undefined;
          }
          for await (const sample of new AudioSampleSink(track).samples()) {
            try {
              const relative = Math.max(0, sample.timestamp - first);
              if (relative >= span) break;
              if (sampleRate === 48000 && channels === 2) {
                sample.setTimestamp(cursor + relative);
                await audio.add(sample);
                continue;
              }
              // Bound memory and preserve the media clock, including gaps.
              const at = Math.round(relative * sampleRate);
              for (let offset = 0; offset < sample.numberOfFrames && at + offset < limit;) {
                const block = Math.floor((at + offset) / blockSize) * blockSize;
                if (block !== start) { await flush(); start = block; }
                buffer ??= new AudioBuffer({ sampleRate, numberOfChannels: channels, length: Math.min(blockSize, limit - start) });
                const pos = at + offset - start;
                const count = Math.min(buffer.length - pos, sample.numberOfFrames - offset);
                for (let ch = 0; ch < channels; ch++) {
                  sample.copyTo(buffer.getChannelData(ch).subarray(pos, pos + count),
                    { format: 'f32-planar', planeIndex: ch, frameOffset: offset, frameCount: count });
                }
                offset += count;
              }
            } finally { sample.close(); }
          }
          await flush();
        }
        async function writeVideo() {
          if (!image || !video) return;
          const track = await image.getPrimaryVideoTrack();
          if (!track) throw new Error('Missing video.');
          const sink = new CanvasSink(track, { width: paired ? 960 : canvas.width, height: canvas.height, fit: 'contain' });
          const paint = canvas.getContext('2d', { alpha: false })!;
          const first = await track.getFirstTimestamp();
          if (paired) {
            // Both joined views have the same clock and audio. Sample them
            // together so a static screen cannot freeze a moving camera.
            const camera = await sound.getPrimaryVideoTrack();
            if (!camera) throw new Error('Missing camera.');
            const inset = new CanvasSink(camera, { width: 320, height: 720, fit: 'contain' });
            const fps = 24;
            function* times(offset: number) {
              for (let frame = 0; frame / fps < span; frame++) yield offset + frame / fps;
            }
            const screens = sink.canvasesAtTimestamps(times(first));
            const cameras = inset.canvasesAtTimestamps(times(await camera.getFirstTimestamp()));
            try {
              for (let frame = 0; frame / fps < span; frame++) {
                const [left, right] = await Promise.all([screens.next(), cameras.next()]);
                paint.fillStyle = 'black';
                paint.fillRect(0, 0, canvas.width, canvas.height);
                if (left.value) paint.drawImage(left.value.canvas, 0, 0);
                if (right.value) paint.drawImage(right.value.canvas, 960, 0);
                await video.add(cursor + frame / fps, Math.min(1 / fps, span - frame / fps));
              }
            } finally { await Promise.all([screens.return(), cameras.return()]); }
            return;
          }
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
  return { clocks, render };
}

export async function combinedViews(videos: VideoSources) {
  if (!videos.screen) throw new Error('Missing screen.');
  const { render } = await prepareRenderer([{ content: videos.camera, videos }]);
  return render('screen', true);
}

export async function joinRecording(takes: Source[]) {
  const { clocks, render } = await prepareRenderer(takes);
  const content = await render();
  const videos = takes[0].videos ? { camera: await render('camera'),
    screen: takes[0].videos?.screen ? await render('screen') : undefined } : undefined;
  return { content, videos, clocks };
}
