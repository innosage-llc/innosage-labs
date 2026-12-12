// Bundle a solved ten-second pair as a private, offline file with no remote dependencies.
import { readFileSync, writeFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { decodeJourney, matchesModel, MAX_JOURNEY_BYTES } from '../public/journey-data.js'
import { cells } from '../src/scene.js'

const code = (name) => readFileSync(new URL('../' + name, import.meta.url), 'utf8')

// These modules have only named imports and exports. Preserve their own scopes.
function sources() {
  return [
    'identity',
    'locate',
    'route-gps',
    'journey-data',
    'journey-renderer',
    'journey-track',
    'journey',
    'panorama',
    'surround',
    'replay',
    'scene',
    'scene-view',
  ]
    .map((name) => {
      const source = code((name.startsWith('scene') ? 'src/' : 'public/') + name + '.js')
      const exports = [...source.matchAll(/^export (?:async )?(?:function|const) (\w+)/gm)].map((m) => m[1])
      const script = source
        .replace(/^import (\{[^}]+\}) from '[^']+'$/gm, 'const $1 = M')
        .replace(/^export /gm, '')
      if (!exports.length || /^(import|export) /m.test(script)) throw new Error('Unsupported viewer module.')
      return 'Object.assign(M,(()=>{\n' + script + '\nreturn {' + exports.join(',') + '}\n})())\n'
    })
    .join('\n')
}

export async function makeView(folder) {
  const part = (name, n) => {
    const path = join(folder, name)
    if (statSync(path).size > n) throw new Error('Unexpected model size.')
    return readFileSync(path)
  }
  const video = part('Scene.mp4', 64 * 1024 * 1024)
  const model = part('Scene.roadatlas', MAX_JOURNEY_BYTES)
  const data = decodeJourney(Uint8Array.from(model).buffer)
  if (!data.relative || !(await matchesModel(data, [new Blob([video])])))
    throw new Error('Choose the original pair from one model directory.')
  let bits = null
  try {
    bits = JSON.parse(part('Scene.atlas-shape.json', 6144)).bits
    cells(bits)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  const styles = ['atlas', 'replay', 'journey'].map((name) => code('public/' + name + '.css')).join('\n')
  const html = `<!doctype html><html lang="en"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; media-src blob:; img-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Road Atlas · Private model</title>
<style>${styles}
html,body,main{height:100%;overflow:hidden}#return{margin-top:15px}#panel{margin:auto;padding:28px;max-width:780px}#panel p{margin:12px 0 16px}#panel h1{font-size:clamp(24px,4vw,40px)}#panel .row{flex-wrap:wrap}#panel{max-height:100%;overflow:auto}
</style>
<main></main><section id="panel" hidden>
<div class="eyebrow">Road Atlas · Private · 本机预览</div>
<h1>One place, two levels of detail</h1>
<p>本机彩色点云 · ${(data.points.length / 16).toLocaleString('en-US')} points · Relative scale</p>
<button class="primary" id="return">Reopen private model · 回到实拍</button>
<section id="coarse" hidden><h2>Member preview · 组内分享预览</h2>
<p>Only this coarse shape could be attached to an approved visit. No image, color, time or path. A place may still be recognizable. Nothing has been sent.</p>
<div id="grid"></div></section></section>
<script>
'use strict'
const M={}
${sources()}
const file=(name,type,base64)=>new File([Uint8Array.from(atob(base64),c=>c.charCodeAt(0))],name,{type})
const pair=[file('Scene.mp4','video/mp4','${video.toString('base64')}'),file('Scene.roadatlas','application/octet-stream','${model.toString('base64')}')]
const bits=${JSON.stringify(bits)}
const panel=document.querySelector('#panel'),main=document.querySelector('main')
let stop,drop
function menu(){
  stop?.()
  main.hidden=true
  panel.hidden=false
  if(bits){
    document.querySelector('#coarse').hidden=false
    drop=M.mountShape(document.querySelector('#grid'),bits)
  }
}
function show(){
  drop?.()
  main.hidden=false
  panel.hidden=true
  stop=M.mountReplay(main,{close:menu,localPreview:{pair}})
  const close=main.querySelector('#rp-close')
  close.title=bits?'Member preview · 查看可分享的粗略模型':'Model details · 模型信息'
  close.setAttribute('aria-label',close.title)
  close.textContent=bits?'3D preview ↗':'Details ↗'
  close.style.padding='0 12px'
}
document.querySelector('#return').onclick=show
show()
</script></html>`
  const dest = join(folder, 'Private model.html')
  writeFileSync(dest, html, { mode: 0o600, flag: 'wx' })
  return dest
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 3) throw new Error('Choose one .local/model-… directory.')
  await makeView(resolve(process.argv[2]))
  console.log(
    'Open Private model.html inside the model folder. It contains sensitive footage. Keep it private.',
  )
}
