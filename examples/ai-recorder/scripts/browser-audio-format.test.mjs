import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { browserUploadAudio } from '../browserUploadAudio.web.ts';

test('WebM from a previous recording retains the exact Opus packets in a repeatable MP4 upload', async () => {
  const source = execFileSync('ffmpeg', ['-v','error','-f','lavfi','-i','sine=frequency=371:duration=1.5','-c:a','libopus','-f','webm','-']);
  const original = new Blob([source], {type:'audio/webm;codecs=opus'});
  const wrapped = await browserUploadAudio(original);
  assert.equal(wrapped.type,'audio/mp4');
  const result = Buffer.from(await wrapped.arrayBuffer());
  assert.equal(result.subarray(4,8).toString(),'ftyp');
  const audioPackets = input => execFileSync('ffmpeg',['-v','error','-i','pipe:0','-map','0:a:0','-c','copy','-f','hash','-hash','sha256','-'], {input}).toString();
  assert.equal(audioPackets(result), audioPackets(source));
  assert.deepEqual(Buffer.from(await (await browserUploadAudio(original)).arrayBuffer()), result);
  assert.deepEqual(Buffer.from(await original.arrayBuffer()), source);
  assert.equal(await browserUploadAudio(wrapped), wrapped);
});
