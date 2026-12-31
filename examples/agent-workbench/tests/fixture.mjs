// Disposable App Server protocol peer. The CLI observer and model are synthetic.
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { once } from 'node:events'
import { WebSocketServer } from 'ws'
import assert from 'node:assert/strict'

export const f = JSON.parse(readFileSync(new URL('../fixtures/thread.json', import.meta.url)))
export async function fakeCodex(socket) {
  const server = createServer()
  const ws = new WebSocketServer({ server })
  server.listen(socket)
  await once(server, 'listening')
  const thread = { preview: '', id: f.thread, sessionId: f.thread, originator: 'codex-tui', cwd: process.cwd(), parentThreadId: null, forkedFromId: null, ephemeral: false,
    turns: [], status: { type: 'idle' } }
  const terminal = []
  const starts = []
  const reads = []
  function notify(method, params, id) {
    for (const peer of ws.clients) peer.send(JSON.stringify({ method, params, id }))
  }
  function start() {
    notify('thread/started', { thread })
  }
  function append(text, reply) {
    const id = 'turn-' + thread.turns.length
    const user = { type: 'userMessage', id: 'u' + id, content: [{ type: 'text', text }] }
    const response = { type: 'agentMessage', id: 'a' + id, text: reply, phase: 'final_answer' }
    const items = [user, { type: 'reasoning', text: f.hidden },
      { type: 'commandExecution', aggregatedOutput: f.hidden },
      { type: 'agentMessage', phase: 'commentary', text: f.hidden }, response]
    thread.turns.push({ id, status: 'completed', items })
    terminal.push(text, reply)
    // A delayed start and repeated completion must not undo or duplicate a final answer.
    for (const method of ['item/completed', 'item/started', 'item/completed']) {
      notify(method, { threadId: f.thread, turnId: id, item: response })
      notify(method, { threadId: f.other, turnId: id, item: { ...response, text: f.unrelated } })
    }
    return id
  }
  const peer = { thread, starts, reads, terminal, append, start, notify,
    close() { for (const c of ws.clients) c.terminate(); ws.close(); server.close() } }
  ws.on('connection', (_client, request) => {
    if (request.url === '/fixture-tui') start()
  })
  ws.on('connection', client => client.on('message', data => {
    const { id, method, params } = JSON.parse(data)
    function respond(result) { client.send(JSON.stringify({ id, result })) }
    assert.ok(method, 'the browser bridge answered a server request')
    if (method === 'initialize') return respond({ userAgent: 'fixture' })
    if (method === 'initialized') return
    assert.equal(params.threadId, f.thread, 'attempted to address a different thread')
    if (method === 'thread/turns/list') {
      assert.equal(params.itemsView, 'full')
      assert.equal(params.sortDirection, 'asc')
      if (peer.unmaterialized && !thread.turns.length) {
        const message = 'thread ' + f.thread + ' is not materialized yet; thread/turns/list is unavailable before first user message'
        return client.send(JSON.stringify({ id, error: { code: -32600, message } }))
      }
      // Force pagination whenever a second turn is present.
      const offset = Number(params.cursor || 0)
      const nextCursor = thread.turns.length > offset + 1 ? String(offset + 1) : null
      return respond({ data: thread.turns.slice(offset, offset + 1), nextCursor })
    }
    if (method === 'thread/read') {
      reads.push(params)
      if (peer.offline) return client.send(JSON.stringify({ id, error: { code: -1, message: f.hidden } }))
      return respond({ thread: { ...thread, id: peer.wrong ? f.other : thread.id,
        turns: params.includeTurns ? thread.turns : [] } })
    }
    assert.equal(method, 'turn/start', 'forbidden RPC')
    starts.push(params)
    const text = params.input[0].text
    if (peer.loseReceipt) return client.terminate()
    if (peer.onlyReceipt) return respond({ turn: { id: 'pending' } })
    const reply = text === f.browser && terminal.includes(f.terminal) ? f.recall :
      text.includes(f.selection) ? f.checklist : 'Unknown'
    const turn = append(text, reply)
    setTimeout(() => respond({ turn: { id: turn } }), 30)
  }))
  return peer
}
