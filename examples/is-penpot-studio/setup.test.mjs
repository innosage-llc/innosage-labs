import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'

const name = 'is-penpot-studio'
const read = file => readFileSync(file, 'utf8')

function fixture(t, { withKit = true } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'studio test-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const example = join(home, 'checkout')
  const source = join(example, 'skill', name)
  const target = join(home, '.agents', 'skills', name)
  const kit = join(home, '.penpot-ai-kit')
  cpSync(join(import.meta.dirname, 'skill', name), source, { recursive: true })
  cpSync(join(import.meta.dirname, 'setup.mjs'), join(example, 'setup.mjs'))
  // Minimal file inventory for the local guard. No kit installer, MCP calls or network.
  if (withKit) {
    const skills = ['router', 'build-screen', 'document-handoff', 'design-to-code-review']
    for (const file of ['AGENTS.md', ...skills.map(s => 'skills/penpot-' + s + '/SKILL.md')]) {
      mkdirSync(dirname(join(kit, file)), { recursive: true })
      writeFileSync(join(kit, file), 'fixture')
    }
  }
  function run(status, ...args) {
    const result = spawnSync(process.execPath, ['setup.mjs', ...args], {
      cwd: example, encoding: 'utf8', env: { HOME: home, USERPROFILE: home },
    })
    assert.equal(result.status, status, result.stderr + result.stdout)
    return status === 0 ? result.stdout : result.stderr
  }
  return { run, target, source, kit }
}

test('plan and verify are read-only, missing kit blocks apply', t => {
  const { run, target } = fixture(t, { withKit: false })
  assert.match(run(0), /missing/)
  assert.match(run(1, '--verify'), /Penpot AI Kit/)
  assert.match(run(1, '--apply'), /Penpot AI Kit/)
  assert.equal(existsSync(dirname(target)), false)
})

test('installs the whole skill, shows both menus and reuses an unchanged copy', t => {
  const { run, target, source } = fixture(t)
  assert.match(run(0, '--plan'), /Studio install/)
  assert.equal(existsSync(target), false)
  const sibling = join(dirname(target), 'another-skill', 'SKILL.md')
  mkdirSync(dirname(sibling), { recursive: true })
  writeFileSync(sibling, 'keep')
  const zh = run(0, '--apply', '--zh')
  const en = run(0, '--verify')
  for (const [output, doc] of [[zh, 'README.zh-CN.md'], [en, 'README.md']]) {
    const choices = output.match(/^\d+\. .+$/gm)
    assert.equal(choices.length, 12)
    assert.match(choices[7], /^8\. (Capture an iOS app in Penpot|将 iOS 应用界面快照导入 Penpot)$/)
    assert.match(choices[8], /^9\. (Capture an Android app in Penpot|将 Android 应用界面快照导入 Penpot)$/)
    assert.match(choices[9], /^10\. (Learn the Studio workflow with Field Notes|用 Field Notes 学习快照与设计提案)$/)
    assert.match(choices[10], /^11\. (Design an app or feature|设计应用或功能)$/)
    assert.match(choices[11], /^12\. (Capture fixture-driven web app states in Penpot|将测试数据驱动的网页应用状态导入 Penpot)$/)
    assert.ok(read(join(import.meta.dirname, doc)).includes(choices.join('\n')))
  }
  for (const file of [
    'SKILL.md', 'agents/openai.yaml', 'references/android-snapshot.md', 'references/canvas.md', 'references/connections.md',
    'references/app-design.md', 'references/field-notes.md', 'references/first-feature.md',
    'references/ios-snapshot.md', 'references/recorder.md', 'references/web-snapshot.md',
    'scripts/app-snapshot.mjs', 'scripts/assert-design-page.js', 'scripts/inspect-tab.js', 'scripts/ios-snapshot.mjs',
  ]) {
    assert.equal(read(join(target, file)), read(join(source, file)))
  }
  const entry = join(target, 'SKILL.md')
  const inode = statSync(entry).ino
  assert.match(run(0, '--apply'), /Studio reuse/)
  assert.equal(statSync(entry).ino, inode)
  assert.equal(read(sibling), 'keep')
})

test('a new checkout updates the installed reference and shows the new menu', t => {
  const { run, source, target } = fixture(t)
  run(0, '--apply')
  const skill = join(source, 'SKILL.md')
  writeFileSync(skill, read(skill).replace('Practice with AI Recorder', 'Try the revised case'))
  appendFileSync(join(source, 'references/recorder.md'), 'Another exercise\n')
  assert.match(run(0, '--plan'), /Studio update/)
  assert.match(run(1, '--verify'), /differs/)
  assert.match(run(0, '--apply'), /Try the revised case/)
  assert.match(run(0, '--verify'), /Try the revised case/)
  assert.match(read(join(target, 'references/recorder.md')), /Another exercise/)
})

test('keeps user edits and untracked files during an update', t => {
  const { run, source, target } = fixture(t)
  run(0, '--apply')
  appendFileSync(join(source, 'SKILL.md'), 'Upstream change\n')
  const ref = join(target, 'references/canvas.md')
  const original = read(ref)
  appendFileSync(ref, 'My note\n')
  assert.match(run(1, '--apply'), /Local edits/)
  assert.equal(read(ref), original + 'My note\n')
  writeFileSync(ref, original)
  writeFileSync(join(target, 'custom.md'), 'keep')
  assert.match(run(1, '--apply'), /Local edits/)
  assert.equal(read(join(target, 'custom.md')), 'keep')
})

test('refuses an unmanaged directory or redirected destination', t => {
  const { run, target, kit } = fixture(t)
  mkdirSync(target, { recursive: true })
  writeFileSync(join(target, 'SKILL.md'), 'personal')
  assert.match(run(1, '--apply'), /Unmanaged/)
  assert.equal(read(join(target, 'SKILL.md')), 'personal')
  rmSync(target, { recursive: true })
  symlinkSync(kit, target, process.platform === 'win32' ? 'junction' : 'dir')
  assert.match(run(1, '--apply'), /regular directory/)
  assert.equal(existsSync(join(kit, 'SKILL.md')), false)
})

test('invalid package leaves the previous version usable', t => {
  const { run, target, source } = fixture(t)
  run(0, '--apply')
  const old = read(join(target, 'SKILL.md'))
  writeFileSync(join(source, 'SKILL.md'), 'truncated')
  assert.match(run(1, '--apply'), /Incomplete Studio menus/)
  assert.equal(read(join(target, 'SKILL.md')), old)
  writeFileSync(join(source, 'SKILL.md'), old)
  assert.match(run(0, '--verify'), /Penpot Studio/)
})
