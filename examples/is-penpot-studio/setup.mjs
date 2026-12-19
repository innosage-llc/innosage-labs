// Install only the Studio skill. Codex handles the official kit separately via llms.txt.
import { createHash } from 'node:crypto'
import {
  lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  renameSync, rmSync, writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

const name = 'is-penpot-studio'
const source = join(import.meta.dirname, 'skill', name)
const agents = join(homedir(), '.agents')
const parent = join(agents, 'skills')
const target = join(parent, name)
const receipt = '.studio.sha256'
const kit = process.env.PENPOT_KIT_HOME || join(homedir(), '.penpot-ai-kit')
const required = [
  'AGENTS.md', 'skills/penpot-router/SKILL.md', 'skills/penpot-build-screen/SKILL.md',
  'skills/penpot-document-handoff/SKILL.md', 'skills/penpot-design-to-code-review/SKILL.md',
]
const files = [
  'SKILL.md', 'agents/openai.yaml', 'references/android-snapshot.md', 'references/canvas.md', 'references/connections.md',
  'references/app-design.md', 'references/field-notes.md', 'references/first-feature.md',
  'references/ios-snapshot.md', 'references/recorder.md', 'references/web-snapshot.md',
  'scripts/app-snapshot.mjs', 'scripts/assert-design-page.js', 'scripts/inspect-tab.js', 'scripts/ios-snapshot.mjs',
]
const stat = path => lstatSync(path, { throwIfNoEntry: false })

// Include extra files and empty directories in the digest. Never follow links.
function digest(root, installed) {
  const hash = createHash('sha256')
  function visit(dir) {
    for (const entry of readdirSync(join(root, dir)).sort()) {
      const path = dir ? dir + '/' + entry : entry
      const full = join(root, path)
      const info = stat(full)
      if (info.isDirectory()) {
        hash.update(JSON.stringify([path, 'directory']))
        visit(path)
      } else if (info.isFile()) {
        if (installed && path === receipt) continue
        hash.update(JSON.stringify([path, info.size]))
        hash.update(readFileSync(full))
      } else {
        throw new Error('Unexpected link or special file at ' + full)
      }
    }
  }
  visit('')
  return hash.digest('hex')
}

function installedDigest() {
  for (const path of [agents, parent, target]) {
    const info = stat(path)
    if (!info) return null
    if (!info.isDirectory()) throw new Error('Expected a regular directory at ' + path)
  }
  const marker = join(target, receipt)
  if (!stat(marker)?.isFile()) throw new Error('Unmanaged skill. Left unchanged at ' + target)
  const actual = digest(target, true)
  if (readFileSync(marker, 'utf8') !== actual + '\n') {
    throw new Error('Local edits detected. Review your copy before updating ' + target)
  }
  return actual
}

// The installed SKILL.md is the only runtime source of menu labels and order.
function menus(root) {
  const body = readFileSync(join(root, 'SKILL.md'), 'utf8')
  const blocks = [...body.matchAll(/^```text\r?\n(Penpot Studio\r?\n[\s\S]*?)\r?\n```\r?$/gm)]
  if (blocks.length !== 2 || blocks.some(match =>
    [...match[1].matchAll(/^(\d+)\. /gm)].map(row => row[1]).join() !== '1,2,3,4,5,6,7,8,9,10,11,12'
  )) throw new Error('Incomplete Studio menus in ' + root)
  return blocks.map(match => match[1])
}

function install(previous, expected) {
  mkdirSync(parent, { recursive: true })
  const work = mkdtempSync(join(parent, '.studio-'))
  const stage = join(work, 'next')
  const backup = join(work, 'previous')
  try {
    for (const file of files) {
      const dest = join(stage, file)
      mkdirSync(dirname(dest), { recursive: true })
      writeFileSync(dest, readFileSync(join(source, file)), { flag: 'wx' })
    }
    if (digest(stage, false) !== expected) throw new Error('Unexpected Studio package contents')
    writeFileSync(join(stage, receipt), expected + '\n', { flag: 'wx' })
    if (installedDigest() !== previous) throw new Error('Installation changed during staging')
    if (previous) renameSync(target, backup)
    try {
      renameSync(stage, target)
      if (installedDigest() !== expected) throw new Error('Failed Studio read-back')
      menus(target)
    } catch (error) {
      if (!stat(stage) && stat(target)) renameSync(target, stage)
      if (previous) renameSync(backup, target)
      throw error
    }
    if (previous) rmSync(backup, { recursive: true })
  } finally {
    if (stat(backup)) console.error('Kept the previous copy at ' + backup)
    else rmSync(work, { recursive: true })
  }
}

function main([mode = '--plan', language, ...rest]) {
  if (!['--plan', '--apply', '--verify'].includes(mode) ||
      (language !== undefined && language !== '--zh') || rest.length) {
    throw new Error('Usage: node setup.mjs [--plan|--apply|--verify] [--zh]')
  }
  const missing = required.filter(file => !stat(join(kit, file))?.isFile())
  const expected = digest(source, false)
  menus(source)
  const previous = installedDigest()
  const action = !previous ? 'install' : previous === expected ? 'reuse' : 'update'
  console.log('Penpot AI Kit files: ' + (missing.length ? 'missing ' + missing.join(', ') : 'present'))
  console.log('Studio ' + action + ' · ' + target)
  if (mode === '--plan') return
  if (missing.length) throw new Error('Set up the official Penpot AI Kit via llms.txt first')
  if (mode === '--apply' && previous !== expected) install(previous, expected)
  if (installedDigest() !== expected) throw new Error('Studio is missing or differs from this checkout')
  console.log('Verified Studio files · ' + expected + '\nMCP connection requires a separate live check.\n')
  console.log(menus(target)[language === '--zh' ? 1 : 0])
}

try {
  main(process.argv.slice(2))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
