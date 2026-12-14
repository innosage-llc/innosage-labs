type ReadRange = (start: number, end: number) => Promise<Uint8Array>;
type Box = { type: string; start: number; end: number };
type MovieTimeline = {
  durationMs?: number;
  fragmented: boolean;
  audioBounds?: { start: number; end: number };
};

const unsupported = 'This video uses an unsupported audio edit timeline.';
const maxIndexBytes = 48 * 1024 * 1024;

async function boxes(read: ReadRange, start: number, end: number): Promise<Box[]> {
  const result: Box[] = [];
  while (start + 8 <= end) {
    const bytes = await read(start, Math.min(start + 16, end));
    const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const size32 = header.getUint32(0);
    const headerLength = size32 === 1 ? 16 : 8;
    const size = size32 === 1 ? Number(header.getBigUint64(8)) : size32 || end - start;
    if (!Number.isSafeInteger(size) || size < headerLength || size > end - start ||
        result.length >= 4096) throw new Error(unsupported);
    result.push({ type: String.fromCharCode(...bytes.subarray(4, 8)), start: start + headerLength, end: start + size });
    start += size;
  }
  return result;
}

async function children(read: ReadRange, box?: Box) {
  return box ? boxes(read, box.start, box.end) : [];
}

async function mediaDuration(read: ReadRange, box: Box): Promise<{start: number; end: number}> {
  const bytes = await read(box.start, Math.min(box.start + 260, box.end));
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = data.getUint8(0);
  const count = data.getUint32(4);
  const width = version ? 20 : 12;
  if (version > 1 || !count || count > 2 || 8 + count * width > data.byteLength) throw new Error(unsupported);
  let duration = 0;
  let start = 0;
  for (let i = 0; i < count; i++) {
    const pos = 8 + i * width;
    const span = version ? Number(data.getBigUint64(pos)) : data.getUint32(pos);
    const time = version ? Number(data.getBigInt64(pos + 8)) : data.getInt32(pos + 4);
    if (!Number.isSafeInteger(span) || span <= 0 || !Number.isSafeInteger(time) ||
        (i < count - 1 ? time !== -1 : time < 0) || data.getUint32(pos + width - 4) !== 65536) {
      throw new Error(unsupported);
    }
    if (time === -1) start += span;
    duration += span;
  }
  return { start, end: duration };
}

async function movieClock(read: ReadRange, header?: Box) {
  if (!header || header.end - header.start < 20) return;
  const raw = await read(header.start, Math.min(header.start + 32, header.end));
  const clock = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const version = clock.getUint8(0);
  if (version > 1 || (version === 1 && raw.byteLength < 32)) return;
  const scale = clock.getUint32(version === 1 ? 20 : 12);
  if (!scale) return;
  const ticks = version === 1 ? Number(clock.getBigUint64(24)) : clock.getUint32(16);
  const durationMs = Math.round(ticks / scale * 1000);
  return { scale, durationMs: Number.isSafeInteger(ticks) && !(version === 0 && ticks === 0xffffffff) &&
    Number.isSafeInteger(durationMs) && durationMs > 0 ? durationMs : undefined };
}

/** The demuxer handles one forward edit with optional initial silence. Refuse timelines it approximates. */
export async function readMovieTimeline(read: ReadRange, size: number): Promise<MovieTimeline> {
  const root = await boxes(read, 0, size);
  // The demuxer requests each movie/fragment index as one contiguous buffer.
  // Check these before it allocates; media data and padding are skipped by size.
  if (root.some(box => ['moov', 'moof', 'mfra'].includes(box.type) && box.end - box.start > maxIndexBytes)) {
    throw new Error('This video has too much metadata to process on this device.');
  }
  const movie = await children(read, root.find(box => box.type === 'moov'));
  const clock = await movieClock(read, movie.find(box => box.type === 'mvhd'));
  const timing = {
    durationMs: clock?.durationMs,
    fragmented: root.some(box => box.type === 'moof') || movie.some(box => box.type === 'mvex'),
  };
  for (const track of movie.filter(box => box.type === 'trak')) {
    const nodes = await children(read, track);
    const media = await children(read, nodes.find(box => box.type === 'mdia'));
    const handler = media.find(box => box.type === 'hdlr');
    if (!handler || handler.end - handler.start < 12) continue;
    const kind = await read(handler.start + 8, handler.start + 12);
    if (String.fromCharCode(...kind) !== 'soun') continue;
    const edits = await children(read, nodes.find(box => box.type === 'edts'));
    const list = edits.find(box => box.type === 'elst');
    if (!list) break;
    if (!clock) throw new Error(unsupported);
    const { start, end } = await mediaDuration(read, list);
    return { ...timing, audioBounds: { start: start / clock.scale, end: end / clock.scale } };
  }
  return timing;
}
