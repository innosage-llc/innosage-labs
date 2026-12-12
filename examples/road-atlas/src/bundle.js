import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { assets } from './files.js'

export function modules() {
  const files = Object.fromEntries(
    [...assets].map(([path, { type, url }]) => [path, [type, readFileSync(url, 'utf8')]]),
  )
  return {
    ...Object.fromEntries(
      ['worker.js', 'http.js', 'atlas.js', 'scene.js'].map((name) => [
        name,
        readFileSync(new URL(name, import.meta.url), 'utf8'),
      ]),
    ),
    'assets.js': 'export default ' + JSON.stringify(files),
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const output = resolve('.local/build')
  mkdirSync(output, { recursive: true })
  for (const [name, source] of Object.entries(modules())) writeFileSync(resolve(output, name), source)
}
