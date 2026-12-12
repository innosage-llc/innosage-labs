// Pack exactly two local clips. The output contains their original bytes,
// including any audio or metadata. Keep it out of source control.
import { createHash } from 'node:crypto'
import { closeSync, lstatSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { extname } from 'node:path'
import { parseArgs } from 'node:util'

const usage = 'node tools/route-view.js --a A.mp4 --b B.mp4 --output preview.html [--same-drive]'
class PreviewError extends Error {}
const asset = (name) =>
  readFileSync(new URL('../public/' + name, import.meta.url), 'utf8').replaceAll('\r\n', '\n')
const modules = [
  'visits',
  'identity',
  'panorama',
  'district',
  'transit',
  'street-renderer',
  'locate',
  'route-gps',
  'gps-hints',
  'route-chart',
  'routes',
]

// Keep each named-export module in its own scope, as in private-view.js.
function bundle() {
  const ready = new Set()
  return modules
    .map((name) => {
      const source = asset(name + '.js')
      const names = [...source.matchAll(/^export (?:async )?(?:function|const) (\w+)/gm)].map((m) => m[1])
      const script = source
        .replace(
          /^import\s*(\{[^}]+\})\s*from\s*['"]\.\/([\w-]+)\.js['"];?[ \t]*$/gm,
          (_, bindings, from) => {
            if (!ready.has(from)) throw new PreviewError('Missing route dependency.')
            return 'const ' + bindings.replace(/\s+as\s+/g, ': ') + " = M['" + from + "']"
          },
        )
        .replace(/^export (?=(?:async )?(?:function|const) )/gm, '')
      if (!names.length || /^(?:import|export) |<\/script/im.test(script))
        throw new PreviewError('Unsupported route module.')
      ready.add(name)
      return `M['${name}'] = (() => {\n${script}\nreturn {${names.join(',')}}\n})()`
    })
    .join('\n')
}

function clip(path) {
  const info = lstatSync(path)
  if (extname(path).toLowerCase() !== '.mp4' || !info.isFile() || info.size > 64 * 1024 * 1024)
    throw new PreviewError('Expected a local MP4 up to 64 MiB.')
  const bytes = readFileSync(path)
  if (bytes.toString('latin1', 4, 8) !== 'ftyp') throw new PreviewError('Missing MP4 file type.')
  return bytes
}

function writePreview({ a, b, output, 'same-drive': sameDrive = false }) {
  if (extname(output).toLowerCase() !== '.html') throw new PreviewError('Choose an HTML output.')
  const clips = [clip(a), clip(b)]
  if (!sameDrive && clips[0].equals(clips[1]))
    throw new PreviewError('Choose clips from different drives or specify --same-drive.')
  const styles = asset('atlas.css') + '\n' + asset('routes.css')
  const script = `'use strict'
const M = {}
${bundle()}
function file(id, name) {
  const data = document.getElementById(id)
  const text = data.textContent
  data.remove()
  // Decode bounded chunks so the browser does not build an array of all bytes.
  const parts = []
  for (let start = 0; start < text.length; start += 262144) {
    const chunk = text.slice(start, start + 262144)
    if (Uint8Array.fromBase64) parts.push(Uint8Array.fromBase64(chunk))
    else parts.push(Uint8Array.from(atob(chunk), c => c.charCodeAt(0)))
  }
  return new File(parts, name, {type:'video/mp4', lastModified:0})
}
M.routes.mountRoutes(document.getElementById('standalone'), {
  initialFiles:[file('clip-0','A.mp4'), file('clip-1','B.mp4')],
  sameDrive:${sameDrive}
})`
  const hash = createHash('sha256').update(script).digest('base64')
  const header = `<!doctype html><html lang="en"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; media-src blob:; img-src data: blob:; connect-src 'none'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Road Atlas · Private routes</title>
<style>${styles}
html,body,#standalone{height:100%;overflow:hidden}
</style>
<div id="standalone" class="routes-screen"></div>
`
  const fd = openSync(output, 'wx', 0o600)
  try {
    writeFileSync(fd, header)
    for (const [i, bytes] of clips.entries()) {
      writeFileSync(fd, '<script type="application/octet-stream" id="clip-' + i + '">')
      writeFileSync(fd, bytes.toString('base64'))
      writeFileSync(fd, '</script>\n')
    }
    writeFileSync(fd, '<script>' + script + '</script></html>\n')
  } catch (error) {
    unlinkSync(output)
    throw error
  } finally {
    closeSync(fd)
  }
}

try {
  const { values, tokens } = parseArgs({
    tokens: true,
    options: {
      a: { type: 'string' },
      b: { type: 'string' },
      output: { type: 'string' },
      'same-drive': { type: 'boolean' },
      help: { type: 'boolean' },
    },
  })
  if (values.help) console.log(usage)
  else {
    if (tokens.length !== Object.keys(values).length) throw new PreviewError('Repeated option.')
    writePreview(values)
    console.log(
      'Private preview created. It includes both original clips and their metadata. Keep it offline.',
    )
  }
} catch (error) {
  console.error(
    error.code === 'EEXIST'
      ? 'Output already exists. Choose a new HTML file.'
      : error instanceof PreviewError
        ? error.message + '\n' + usage
        : 'Choose two regular local MP4 files up to 64 MiB each and a writable HTML destination.\n' + usage,
  )
  process.exitCode = 1
}
