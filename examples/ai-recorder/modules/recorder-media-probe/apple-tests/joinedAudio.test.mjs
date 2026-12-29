// macOS, Xcode and FFmpeg. Run under with-build-scratch run -- node --test …
import { test, after } from 'node:test';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

const home = mkdtempSync(join(process.env.BUILD_SCRATCH_DIR || tmpdir(), 'join-audio-'));
after(() => rmSync(home, { recursive: true, force: true }));
const folder = join(home, 'Library/Application Support/RecorderInterviews/Saved');
const output = join(home, 'Documents/recorder-joins');
for (const dir of [folder, output]) mkdirSync(dir, { recursive: true });
const program = join(home, 'join');
execFileSync('xcrun', ['swiftc', '-j1', '-module-cache-path', join(home, 'modules'),
  '../ios/JoinedRecording.swift', 'JoinedAudio.swift', '-o', program], { cwd: import.meta.dirname });
for (const [color, hz] of [['red',513],['blue',0],['green',917]]) {
  execFileSync('ffmpeg', ['-nostdin','-v','error','-f','lavfi','-i','color=' + color + ':s=320x180:r=25:d=' + (hz ? 2 : 1),
    ...(hz ? ['-f','lavfi','-i','sine=f=' + hz + ':duration=2:sample_rate=48000','-c:a','aac'] : []),
    '-c:v','libx264','-pix_fmt','yuv420p',join(folder, color[0] + '.mp4')]);
}
for (const sequence of ['rbg','brg','rgb','brbbgb','bb']) {
  test('decode camera export with trackless blue spans ' + sequence, () => {
    const file = join(output, sequence + '.mp4');
    const result = execFileSync(program, [file, sequence, home],
      { env: { ...process.env, HOME: home, CFFIXED_USER_HOME: home }, encoding: 'utf8' });
    console.log(sequence, result.trim().replaceAll('\n', ', '));
  });
}
