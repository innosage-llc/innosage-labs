// Only the native TUI starts threads. Observe its dedicated app server before spawning the TUI.
import { once } from 'node:events'
import WebSocket from 'ws'

export async function connectCodex(path) {
  const socket = new WebSocket('ws+unix:' + path + ':/', { handshakeTimeout: 5000 })
  const pending = new Map()
  let sequence = 0
  let threadId
  let closed = false

  function close() {
    closed = true
    socket.terminate()
    for (const request of pending.values()) request.reject(new Error('Disconnected'))
    pending.clear()
  }

  function call(method, params) {
    return new Promise((resolve, reject) => {
      if (closed) return reject(new Error('Disconnected'))
      const id = ++sequence
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error('Codex timed out'))
      }, 8000)
      pending.set(id, {
        resolve(value) { clearTimeout(timer); resolve(value) },
        reject(error) { clearTimeout(timer); reject(error) }
      })
      socket.send(JSON.stringify({ method, params, id }))
    })
  }

  socket.on('error', close)
  socket.on('close', close)
  socket.on('message', data => {
    const { method, id, params, result, error } = JSON.parse(data)
    if (!method) {
      const request = pending.get(id)
      pending.delete(id)
      if (error) request?.reject(new Error('Codex request failed'))
      else request?.resolve(result)
    }
    // Never handle server requests such as approvals. The TUI owns these.
    if (method === 'thread/started' && !threadId) {
      const t = params.thread
      if (!t.ephemeral && !t.parentThreadId && t.cwd === process.cwd()) threadId = t.id
    }
    if (method === 'thread/closed' && params.threadId === threadId) close()
  })
  await once(socket, 'open')
  await call('initialize', { clientInfo: { name: 'agent_workbench', version: '1.0' } })
  socket.send(JSON.stringify({ method: 'initialized' }))

  return {
    name: 'Codex',
    close,
    matches(id) { return !closed && !!threadId && threadId === id },
    async read(expected) {
      if (!threadId) throw new Error('Missing original thread')
      const { thread } = await call('thread/read', { threadId, includeTurns: true })
      if (thread.id !== threadId || !['idle', 'active'].includes(thread.status.type)) {
        throw new Error('Original thread unavailable')
      }
      const messages = []
      for (const turn of thread.turns) {
        for (const item of turn.items) {
          const id = turn.id + '/' + item.id
          if (item.type === 'userMessage') {
            const text = item.content.filter(part => part.type === 'text').map(part => part.text).join('\n')
            if (text) messages.push({ id, role: 'user', text })
          } else if (item.type === 'agentMessage' && ['final_answer', null].includes(item.phase) && item.text) {
            messages.push({ id, role: 'agent', text: item.text })
          }
        }
      }
      const last = thread.turns.at(-1)
      return {
        threadId, messages, observed: thread.turns.some(t => t.id === expected),
        failed: ['failed', 'interrupted'].includes(last?.status),
        busy: thread.status.type === 'active' || last?.status === 'inProgress'
      }
    },
    async send(text, operationId) {
      const { turn } = await call('turn/start', {
        threadId, clientUserMessageId: operationId, input: [{ type: 'text', text }]
      })
      if (!turn?.id) throw new Error('Unconfirmed turn')
      return turn.id
    }
  }
}
