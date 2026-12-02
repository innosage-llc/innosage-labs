import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { matchPolicy } from '../deviceMatchEvidence.ts';

const [assets, enrollA, queryA, enrollB, queryB, guest] = process.argv.slice(2);
assert.ok(assets && enrollA && queryA && enrollB && queryB && guest, 'public enrollment-a.wav heldout-a.wav enrollment-b.wav heldout-b.wav guest.wav');
const requests = [];
const server = createServer(async (req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname;
  if (req.method !== 'GET') { res.writeHead(405).end(); return; }
  if (pathname === '/') { res.writeHead(200, {'Content-Type':'text/html'}).end('<title>Recorder browser voice check</title>'); return; }
  if (pathname !== '/recorder-speaker.worker.js' && !/^\/voice-assets\/[a-zA-Z0-9._/-]+$/.test(pathname)) { res.writeHead(404).end(); return; }
  requests.push(pathname);
  try {
    const bytes = await readFile(join(resolve(assets), pathname.slice(1)));
    res.writeHead(200, {'Content-Type': {'.js':'application/javascript','.wasm':'application/wasm'}[extname(pathname)] ?? 'application/octet-stream'}).end(bytes);
  } catch { res.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
const browser = await chromium.launch({channel:'chrome',headless:true});
try {
  const site = 'http://127.0.0.1:' + server.address().port;
  const ctx = await browser.newContext();
  const offSite = [];
  await ctx.route('**/*', route => {
    if (new URL(route.request().url()).origin !== site || route.request().method() !== 'GET') {
      offSite.push(route.request().method()); return route.abort();
    }
    return route.continue();
  });
  const page = await ctx.newPage();
  await page.goto(site);
  const pcm = [enrollA, queryA, enrollB, queryB, guest].map(file =>
    execFileSync('ffmpeg',['-v','error','-i',file,'-vn','-ac','1','-ar','16000','-f','f32le','pipe:1'],{maxBuffer:4000000}).toString('base64'));
  const { scores, elapsed, dimensions } = await page.evaluate(async encoded => {
    const worker = new Worker('/recorder-speaker.worker.js', {type:'module'});
    const vectors = [];
    const elapsed = [];
    function cosine(a,b) {
      let dot = 0, x = 0, y = 0;
      for (let i=0; i<a.length; i++) { dot+=a[i]*b[i]; x+=a[i]*a[i]; y+=b[i]*b[i]; }
      return dot/Math.sqrt(x*y);
    }
    try {
      for (const [id, text] of encoded.entries()) {
        const buffer = Uint8Array.from(atob(text), c=>c.charCodeAt(0)).buffer;
        const began=performance.now();
        const vector = await new Promise((resolve,reject)=>{
          worker.onerror=()=>reject(new Error('Speaker worker failed'));
          worker.onmessage=({data})=>data.error ? reject(new Error(data.error)) : resolve(data.vector);
          worker.postMessage({id, samples:new Float32Array(buffer),sampleRate:16000},[buffer]);
        });
        elapsed.push(Math.round(performance.now()-began)); vectors.push(vector);
      }
      return {dimensions:vectors.map(v=>v.length),elapsed, scores:[1,3,4].map(i => [cosine(vectors[i],vectors[0]),cosine(vectors[i],vectors[2])])};
    } finally { worker.terminate(); }
  },pcm);
  assert.deepEqual(offSite,[]);
  assert.deepEqual(dimensions,[192,192,192,192,192]);
  assert.equal(requests.filter(p=>p.endsWith('.wasm')).length,1);
  assert.equal(requests.filter(p=>p.endsWith('.bin')).length,2);
  const outcomes = scores.map(pair=>{
    const ranking=pair.map((score,index)=>({score,index})).sort((a,b)=>b.score-a.score);
    return ranking[0].score<matchPolicy.minimumCosine?'unknown':ranking[0].score-ranking[1].score<matchPolicy.minimumLead?'needs_review':ranking[0].index;
  });
  console.log(JSON.stringify({browser:browser.version(),profileDimensions:192,modelSha256:'e6af4d4c444f3dab01d991bb9b7d5af98eb979e329f6c8880a19d5553561ed25',scores,elapsedMs:elapsed,outcomes,externalRequests:offSite.length},null,2));
  assert.deepEqual(outcomes,[0,1,'unknown']);
} finally { await browser.close(); await new Promise(resolve=>server.close(resolve)); }
