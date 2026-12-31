#!/usr/bin/env node
// Executable stand-ins only on the offline startup test's private PATH.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { basename } from 'node:path'
import { once } from 'node:events'
import WebSocket from 'ws'
import { f, fakeCodex } from './fixture.mjs'

const [, executable, ...args] = process.argv
if (basename(executable) === 'x-terminal-emulator' || args[0] === '-a') {
  writeFileSync(process.env.HOME + '/terminal', 'requested')
  if (process.env.FAIL_OPEN) process.exit(1)
  if (args[0] === '-a') {
    assert.equal(args[1], 'Terminal')
    execFileSync(args[2], [], { timeout: 18000 })
  } else {
    assert.equal(args[0], '-e')
    execFileSync(args[1], args.slice(2), { timeout: 18000 })
  }
} else if (basename(executable) !== 'codex') {
  if (process.env.FAIL_OPEN) process.exit(1)
  assert.equal(args.length, 1)
  copyFileSync(args[0], process.env.HOME + '/open.html')
} else if (args[1] === 'daemon') {
  assert.deepEqual(args, ['app-server', 'daemon', 'version'])
  if (process.env.NO_DAEMON) process.exit(1)
  console.log(JSON.stringify({ status: 'running', socketPath: process.env.HOME + '/app.sock' }))
} else if (args[0] === 'app-server') {
  assert.deepEqual(args.slice(0, 2), ['app-server', '--listen'])
  assert.match(args[2], /^unix:\/\/\/tmp\/agent-workbench-\w+\/app\.sock$/)
  const peer = await fakeCodex(args[2].slice('unix://'.length))
  peer.unmaterialized = Boolean(process.env.CODEX_HOME)
} else {
  assert.equal(args[0], '--remote')
  assert.equal(args.length, 2)
  assert.match(args[1], /^unix:\/\/\/tmp\/agent-workbench-\w+\/app\.sock$/)
  const cli = new WebSocket('ws+unix:' + args[1].slice('unix://'.length) + ':/fixture-tui')
  const [message] = await once(cli, 'message')
  const { thread } = JSON.parse(message).params
  assert.equal(thread.id, f.thread)
  assert.equal(process.env.CODEX_THREAD_ID, undefined)
  assert.equal(process.env.CODEX_SESSION_ID, undefined)
  if (process.env.CODEX_HOME) {
    writeFileSync(process.env.HOME + '/new-tui', process.cwd())
    for (let i = 0; i < 400 && !existsSync(process.env.HOME + '/quit'); i++) await delay(25)
    cli.close()
    process.exit()
  }
  const receipt = execFileSync(process.execPath, ['open.mjs'], {
    env: { ...process.env, CODEX_THREAD_ID: thread.id }, timeout: 8000, encoding: 'utf8'
  })
  assert.match(receipt, /Workbench connected/)
  cli.close()
}
