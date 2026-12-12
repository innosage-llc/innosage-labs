// Optional CPU workflow. The video path is passed as an argument, never evaluated as code.
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { makeView } from './private-view.js'

const home = resolve(import.meta.dirname, '..')
const python = process.env.ATLAS_PYTHON || join(home, '.local', 'solve-venv', 'bin', 'python')
if (!existsSync(python)) {
  console.error('Install the local solver in .local/solve-venv first. See MODEL.md.')
  process.exit(1)
}
const solver = spawnSync(python, [join(home, 'tools', 'reconstruct.py'), ...process.argv.slice(2)], {
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'inherit'],
})
process.stdout.write(solver.stdout || '')
if (solver.status !== 0) process.exit(solver.status || 1)
const match = solver.stdout.match(/^Saved privately at (\.local\/model-[a-z0-9_-]+)\/$/m)
if (match) {
  const page = await makeView(join(home, match[1]))
  console.log('Open', page)
  console.log(
    'This HTML contains your clip. Keep it private. Choose 3D preview to inspect the optional member view.',
  )
}
