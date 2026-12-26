#!/usr/bin/env node
// Executable stand-ins only on the offline startup test's private PATH.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync } from 'node:fs'
import { basename } from 'node:path'
import { once } from 'node:events'
import WebSocket from 'ws'
import { f, fakeCodex } from './fixture.mjs'

const [, executable, ...args] = process.argv
if (basename(executable) !== 'codex') {
  assert.equal(args.length, 1)
  copyFileSync(args[0], process.env.HOME + '/open.html')
} else if (args[0] === 'app-server') {
  assert.deepEqual(args.slice(0, 2), ['app-server', '--listen'])
  assert.match(args[2], /^unix:\/\/\/tmp\/agent-workbench-\w+\/app\.sock$/)
  await fakeCodex(args[2].slice('unix://'.length))
} else {
  assert.equal(args[0], '--remote')
  assert.equal(args.length, 2)
  assert.match(args[1], /^unix:\/\/\/tmp\/agent-workbench-\w+\/app\.sock$/)
  const cli = new WebSocket('ws+unix:' + args[1].slice('unix://'.length) + ':/fixture-tui')
  const [message] = await once(cli, 'message')
  const { thread } = JSON.parse(message).params
  assert.equal(thread.id, f.thread)
  const receipt = execFileSync(process.execPath, ['open.mjs'], {
    env: { ...process.env, CODEX_THREAD_ID: thread.id }, timeout: 8000, encoding: 'utf8'
  })
  assert.match(receipt, /Workbench connected/)
  cli.close()
}
