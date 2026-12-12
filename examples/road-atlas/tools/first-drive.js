// Prepare a short, private atlas from one recording. Only explicit local files
// or one flat folder are read. No network client, account, or atlas writes.
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openAsBlob,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs'
import { basename, extname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { localMedia } from './local-media.js'
import { driveFingerprint } from '../public/identity.js'

const home = resolve(import.meta.dirname, '..')
const local = join(home, '.local')
const extensions = ['.mp4', '.mov', '.m4v', '.webm']
const codecs = new Set(['h264', 'hevc', 'av1', 'vp8', 'vp9', 'mpeg4', 'mjpeg', 'prores'])
const check = (ok, text) => {
  if (!ok) throw new Error(text)
}
const supported = (name) => extensions.includes(extname(name).toLowerCase())
const format = ['-protocol_whitelist', 'file', '-format_whitelist', 'mov,matroska,webm']
const profiles = ['Front', 'Right', 'Rear', 'Left']
const usage = `Road Atlas · Private drive
  node tools/first-drive.js --demo
  node tools/first-drive.js [--at 42.5] [--panorama] <folder or 1–4 co-starting video files>
  node tools/first-drive.js --check

Use --panorama only for a single stitched 2:1 equirectangular file.
The preview spans up to 30 seconds around --at (elapsed seconds), or the middle.
Output stays under .local. No login or GPS required.`
function run(command, args, message, timeout = 180000) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    timeout,
    maxBuffer: 2 * 1024 * 1024,
    windowsHide: true,
  })
  check(
    !result.error && result.status === 0,
    result.error?.code === 'ENOENT'
      ? 'Missing ' + command + '. Install FFmpeg with ffprobe, libx264 and v360.'
      : message,
  )
  return result.stdout
}
function prerequisite(pano) {
  check(parseInt(process.versions.node) >= 24, 'Use Node.js 24 or newer.')
  const enc = run('ffmpeg', ['-hide_banner', '-encoders'], 'Cannot run FFmpeg.')
  check(/\blibx264\b/.test(enc), 'FFmpeg needs the libx264 video encoder.')
  check(
    run('ffprobe', ['-version'], 'Cannot run ffprobe.').includes('ffprobe version'),
    'Cannot identify ffprobe.',
  )
  if (pano)
    check(
      /\bv360\b/.test(run('ffmpeg', ['-hide_banner', '-filters'], 'Cannot list FFmpeg filters.')),
      'This FFmpeg needs the v360 filter for a stitched panorama.',
    )
}
export function parseOptions(argv) {
  const files = []
  let pano = false,
    demo = false,
    at = null
  for (let i = 0; i < argv.length; i++) {
    const s = argv[i]
    if (s === '--panorama') pano = true
    else if (s === '--demo') demo = true
    else if (s === '--at') {
      const raw = argv[++i]
      check(
        at === null && /^\d+(?:\.\d+)?$/.test(raw) && Number.isFinite(+raw),
        'Use --at followed by elapsed seconds.',
      )
      at = +raw
    } else if (s === '--') {
      files.push(...argv.slice(i + 1))
      break
    } else {
      check(!s.startsWith('-'), 'Unknown option. Run with --help.')
      files.push(s)
    }
  }
  check(
    demo ? !files.length && !pano && at === null : files.length >= 1 && files.length <= 4,
    'Use --demo alone or choose one to four videos from one capture.',
  )
  return { files, pano, demo, at }
}
export function collect(inputs) {
  let files = inputs.map((f) => resolve(f))
  const info = (f) => {
    try {
      return lstatSync(f)
    } catch {
      throw new Error('Cannot read this path. Select a local file or one capture folder.')
    }
  }
  if (files.length === 1 && info(files[0]).isDirectory()) {
    const folder = files[0]
    files = readdirSync(folder)
      .filter((n) => !n.startsWith('.') && supported(n))
      .sort()
      .map((n) => join(folder, n))
  }
  check(
    files.length >= 1 && files.length <= 4,
    'Choose a single capture with one to four MP4, MOV, M4V or WebM videos. For dual-fisheye sources, first export a stitched 2:1 video.',
  )
  const takeIds = new Set()
  const seen = new Set()
  const clips = files.map((file, i) => {
    const item = info(file)
    check(
      item.isFile() && item.size && supported(file),
      'Use nonempty regular video files. Symlinks, playlists and raw camera projects are unsupported.',
    )
    const name = basename(file, extname(file))
    const stamp = name.match(/(?:^|\D)(20\d\d[-_]?\d\d[-_]?\d\d[T _-]?\d\d[-_]?\d\d[-_]?\d\d)(?!\d)/)
    if (stamp) takeIds.add(stamp[1].replace(/\D/g, ''))
    const m = name.match(/(?:^|[^a-z])(front|left|right|rear|back)(?=[^a-z]|$)/i)?.[1]?.toLowerCase()
    const label = m === 'back' ? 'Rear' : m ? m[0].toUpperCase() + m.slice(1) : 'View ' + (i + 1)
    check(!seen.has(label), 'Repeated camera label. Choose one recording per direction from the same start.')
    seen.add(label)
    return { file, label }
  })
  check(takeIds.size <= 1, 'Different recording times in clip names. Select clips from a single start.')
  const order = ({ label }) => (profiles.includes(label) ? profiles.indexOf(label) : profiles.length)
  return clips.sort((a, b) => order(a) - order(b))
}
function probe(clip) {
  const stream = JSON.parse(
    run(
      'ffprobe',
      [
        '-v',
        'error',
        ...format,
        '-show_entries',
        'format=duration:stream=width,height,start_time,duration,codec_name,codec_type:stream_disposition=attached_pic',
        '-of',
        'json',
        clip.file,
      ],
      'Unreadable container. Export a standard MP4, MOV or WebM.',
    ),
  )
  const v = stream.streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic)
  const length = +(v?.duration ?? stream.format?.duration)
  check(
    v?.width > 0 && v.height > 0 && Number.isFinite(length) && length >= 1 && length <= 86400,
    'Use a decodable video lasting from one second to one day.',
  )
  return {
    ...clip,
    duration: length,
    streamStart: Number(v.start_time ?? 0),
    codec: codecs.has(v.codec_name) ? v.codec_name : 'other',
    ratio: v.width / v.height,
  }
}
export function range(clips, pano, at) {
  const times = clips.map((c) => c.duration),
    end = Math.floor(Math.min(...times) * 10) / 10
  check(
    Math.max(...times) - Math.min(...times) <= 2,
    'Durations differ by over two seconds. Check alignment or select a single view.',
  )
  check(
    !pano || (clips.length === 1 && Math.abs(clips[0].ratio - 2) < 0.02),
    'Panorama mode needs exactly one stitched 2:1 video. Export equirectangular first.',
  )
  check(
    at === null || (Number.isFinite(at) && at >= 0 && at < end),
    'Choose --at within the common duration.',
  )
  const length = Math.min(30, end)
  const lastStart = Math.round((end - length) * 10)
  const start = Math.max(0, Math.min(lastStart, Math.round(((at ?? end / 2) - length / 2) * 10))) / 10
  const moment = Math.min(Math.round((at ?? end / 2) * 10), Math.round(end * 10) - 1)
  return { start, length, at: moment / 10 }
}
function encode(clip, dir, i, window, angle) {
  const out = 'view-' + (i + 1)
  const { start, length } = window
  const convert =
    angle === undefined
      ? 'scale=960:600:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1'
      : 'v360=input=equirect:output=flat:w=960:h=540:h_fov=100:v_fov=68:yaw=' + angle + ',setsar=1'
  const path = join(dir, out + '.mp4')
  const safe = ['-nostdin', '-v', 'error', '-threads', '4', '-filter_threads', '4']
  run(
    'ffmpeg',
    [
      ...safe,
      ...format,
      '-ss',
      String(start),
      '-i',
      clip.file,
      '-t',
      String(length),
      '-map',
      '0:V:0',
      '-map_metadata',
      '-1',
      '-map_chapters',
      '-1',
      '-an',
      '-sn',
      '-dn',
      '-vf',
      // Some cameras begin video after audio. Hold the first available frame
      // through that leading fraction so the preview starts at the window origin.
      'fps=20:start_time=0,' + convert + ',format=yuv420p',
      '-c:v',
      'libx264',
      '-threads',
      '4',
      '-crf',
      '19',
      '-preset',
      'veryfast',
      '-g',
      '20',
      '-movflags',
      '+faststart',
      path,
    ],
    'Cannot build the local preview. Try a shorter H.264 clip and check free space.',
  )
  const rendered = probe({ file: path })
  check(
    rendered.streamStart === 0 && Math.abs(rendered.duration - length) <= 0.051,
    'Preview timing differs from the source. Check for missing frames.',
  )
  const thumbs = join(dir, out + '-%02d.jpg')
  run(
    'ffmpeg',
    [
      ...safe,
      '-i',
      path,
      '-vf',
      'fps=9/' + length + ',scale=384:240:force_original_aspect_ratio=decrease',
      '-frames:v',
      '9',
      '-q:v',
      '3',
      thumbs,
    ],
    'Could not sample this video. Check decoding.',
  )
  check(
    readdirSync(dir).filter((n) => n.startsWith(out + '-') && n.endsWith('.jpg')).length === 9,
    'Incomplete preview. Try another section or a longer clip.',
  )
  return { label: angle === undefined ? clip.label : angle + '°', src: out + '.mp4' }
}
export async function build({ files, pano, demo, at }) {
  prerequisite(pano)
  mkdirSync(local, { recursive: true, mode: 0o700 })
  check(lstatSync(local).isDirectory(), 'Expected .local to be a regular directory.')
  if (demo) {
    const generated = run(
      process.execPath,
      [join(home, 'tools', 'sample-drive.js')],
      'Cannot generate the fictional boulevard. Check Node, FFmpeg and disk space.',
    )
    const folder = generated.trim().split('\n').at(-1)
    check(folder.startsWith(join(local, 'boulevard-')), 'Sample generation failed.')
    files = [folder]
    at = at ?? 3.3
    console.log('Fictional sample and 3D route · .local/' + basename(folder))
  }
  const clips = collect(files).map(probe)
  const window = range(clips, pano, at)
  const fingerprint = await driveFingerprint(await Promise.all(clips.map((c) => openAsBlob(c.file))))
  const output = mkdtempSync(join(local, 'field-'))
  chmodSync(output, 0o700)
  const views = pano
    ? [0, 90, 180, -90].map((a, i) => encode(clips[0], output, i, window, a))
    : clips.map((c, i) => encode(c, output, i, window))
  const data = {
    demo,
    layout: pano ? 'panorama' : views.length > 1 ? 'multiple' : 'single',
    inputs: clips.length,
    codecs: [...new Set(clips.map((c) => c.codec))].sort(),
    ...window,
    views,
    fingerprint,
  }
  const put = (name, value) => writeFileSync(join(output, name), value, { flag: 'wx', mode: 0o600 })
  for (const part of ['html', 'css', 'js'])
    put('index.' + part, readFileSync(join(import.meta.dirname, 'field', 'index.' + part)))
  put('local-media.js', localMedia())
  put('recording.js', 'window.FIELD=' + JSON.stringify(data) + ';\n')
  console.log(
    'Open .local/' +
      basename(output) +
      '/index.html · ' +
      clips.length +
      ' input(s) · ' +
      views.length +
      ' views · ' +
      window.length +
      ' s',
  )
  console.log('Private footage and bookmarks stay on this device. Check camera order and timing yourself.')
  return output
}
async function main() {
  const args = process.argv.slice(2)
  if (!args.length || args[0] === '--help') return console.log(usage)
  if (args.length === 1 && args[0] === '--check') {
    prerequisite(true)
    console.log('Ready · Node, ffprobe, FFmpeg, H.264 and panorama filter')
    return
  }
  await build(parseOptions(args))
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    // OS and decoder errors can contain local paths or untrusted metadata.
    console.error(
      error.code || error instanceof SyntaxError
        ? 'Cannot read or write local media. Check permissions, free space and format.'
        : error.message,
    )
    process.exitCode = 1
  })
}
