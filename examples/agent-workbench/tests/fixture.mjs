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
  const thread = { id: f.thread, cwd: process.cwd(), parentThreadId: null, ephemeral: false,
    turns: [], status: { type: 'idle' } }
  const terminal = []
  const starts = []
  const reads = []
  function notify(method, params) {
    for (const peer of ws.clients) peer.send(JSON.stringify({ method, params }))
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
  const peer = { thread, starts, reads, terminal, append, start,
    close() { for (const c of ws.clients) c.terminate(); ws.close(); server.close() } }
  ws.on('connection', (_client, request) => {
    if (request.url === '/fixture-tui') start()
  })
  ws.on('connection', client => client.on('message', data => {
    const { id, method, params } = JSON.parse(data)
    function respond(result) { client.send(JSON.stringify({ id, result })) }
    if (method === 'initialize') return respond({ userAgent: 'fixture' })
    if (method === 'initialized') return
    assert.equal(params.threadId, f.thread, 'attempted to address a different thread')
    if (method === 'thread/read') {
      reads.push(params)
      if (peer.offline) return client.send(JSON.stringify({ id, error: { code: -1, message: f.hidden } }))
      return respond({ thread: peer.wrong ? { ...thread, id: f.other, turns: [] } : thread })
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
