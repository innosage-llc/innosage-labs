// The standard frame APIs live in a worker. Chromium exposes an earlier
// processor/generator pair on Window. Both use the same source-driven pump.
export function framePump(generator, width, height, fault) {
  const writer = generator.writable.getWriter();
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw Error('Cannot prepare the video surface');
  let current, held, closed = false, last = -Infinity, heartbeat;
  const fail = () => { if (!closed) fault(); };
  writer.closed.catch(fail);

  async function write(input) {
    const now = Math.round(performance.now() * 1000);
    const timestamp = Math.max(last + 1, now);
    // Generated and replacement tracks can have unrelated timestamp epochs.
    last = timestamp;
    let frame;
    if (input && input !== held && input.displayWidth === width && input.displayHeight === height) {
      frame = new VideoFrame(input, { timestamp });
    } else {
      ctx.fillStyle = 'black';
      ctx.fillRect(0, 0, width, height);
      if (input) {
        const scale = Math.min(width / input.displayWidth, height / input.displayHeight);
        const w = input.displayWidth * scale, h = input.displayHeight * scale;
        ctx.drawImage(input, (width - w) / 2, (height - h) / 2, w, h);
      }
      frame = new VideoFrame(canvas, { timestamp });
    }
    if (input && input !== held) {
      held?.close();
      held = frame.clone();
    }
    try { await writer.write(frame); } finally { frame.close(); }
  }

  let trailing, flush;
  function discardTrailing() {
    clearTimeout(flush);
    trailing?.close();
    trailing = flush = undefined;
  }

  async function pump(reader, ready) {
    let next = 0;
    while (current === reader) {
      const { done, value } = await reader.read();
      if (done) return;
      try {
        if (current !== reader) return;
        const now = performance.now();
        if (now + 3 < next) {
          // A window can stop repainting after this update. Retain only the
          // newest early frame. On continuous input the reader always takes
          // precedence over the timer, even in a throttled background tab.
          trailing?.close();
          trailing = value.clone();
          flush ??= setTimeout(() => {
            if (current !== reader) return;
            next = Math.max(next + 1000 / 30, performance.now());
            void write(trailing).catch(fail);
            discardTrailing();
          }, next - now);
          continue;
        }
        discardTrailing();
        next = next ? Math.max(next + 1000 / 30, now) : now + 1000 / 30;
        await write(value);
        ready();
      } finally { value.close(); }
    }
  }

  let attached;
  function detach() {
    attached?.(false);
    clearInterval(heartbeat);
    discardTrailing();
    held?.close();
    held = undefined;
    const old = current;
    current = undefined;
    if (old) void old.cancel().catch(() => {});
  }
  function replace(track, seed) {
    detach();
    if (closed) { seed?.close(); return; }
    if (!track) {
      // Commit black immediately. Repeat only the blackout to keep a video
      // tail when the user saves with the camera still paused.
      const black = () => { if (!current && !closed) return write().catch(fail); };
      const committed = black();
      heartbeat = setInterval(() => { if (writer.desiredSize > 0) black(); }, 100);
      return committed;
    }
    // Never borrow a still from a previous source. A matching preview can
    // supply the first visible picture until the next source change.
    const started = new Promise(resolve => {
      // A live source can be slow or silent. Let its owner release that
      // input and retry, keeping the other tracks and current take intact.
      const timeout = setTimeout(() => resolve(false), 2500);
      attached = (ok = true) => { clearTimeout(timeout); resolve(ok); };
    });
    const ready = attached;
    if (seed) void write(seed).then(ready, fail).finally(() => seed.close());
    const processor = new MediaStreamTrackProcessor({ track, maxBufferSize: 1 });
    const reader = current = processor.readable.getReader();
    // A still window may stop producing frames altogether. Keep its last
    // picture seekable through the audio tail. Detaching drops it immediately.
    heartbeat = setInterval(() => {
      if (current === reader && writer.desiredSize > 0 && performance.now() * 1000 - last >= 250000) {
        if (track.muted) { held?.close(); held = undefined; }
        void write(held).catch(fail);
      }
    }, 250);
    void pump(reader, ready).catch(() => { if (current === reader) fail(); });
    return started;
  }
  return { replace, close() {
    closed = true;
    detach();
    void writer.close().catch(() => {});
  } };
}

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  let feed, input;
  const fault = () => self.postMessage({ error: true });
  self.onmessage = async ({ data }) => {
    try {
      if (data.width) {
        if (typeof MediaStreamTrackProcessor !== 'function') return fault();
        const generator = new VideoTrackGenerator();
        feed = framePump(generator, data.width, data.height, fault);
        const output = generator.track;
        self.postMessage({ output }, [output]);
      } else {
        input?.stop();
        input = data.input;
        const ready = await feed.replace(input, data.seed);
        self.postMessage({ sequence: data.sequence, ready });
      }
    } catch { fault(); }
  };
}
