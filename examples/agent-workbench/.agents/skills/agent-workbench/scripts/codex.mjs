import { once } from 'node:events'
import { unixWebSocket } from './unix.mjs'

// With a shared daemon the caller supplies the only allowed ID up front.
// Only a fresh private server may derive it from the TUI's first start.
export async function connectCodex(path, caller) {
  const { socket, destroy } = unixWebSocket(path)
  const disconnected = Promise.withResolvers()
  const original = Promise.withResolvers()
  const pending = new Map()
  let sequence = 0
  let threadId = caller
  let closed = false

  function close() {
    if (closed) return
    closed = true
    destroy()
    disconnected.resolve()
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
        method,
        resolve(value) { clearTimeout(timer); resolve(value) },
        reject(error) { clearTimeout(timer); reject(error) }
      })
      socket.send(JSON.stringify({ method, params, id }))
    })
  }

  socket.addEventListener('error', close)
  socket.addEventListener('close', close)
  socket.addEventListener('message', ({ data }) => {
    const { method, id, params, result, error } = JSON.parse(data)
    if (!method) {
      const request = pending.get(id)
      pending.delete(id)
      // A newly created private TUI has no turn store until its first prompt.
      // Only this specific Codex response represents an empty conversation.
      if (!caller && request?.method === 'thread/turns/list' && error?.code === -32600 &&
          error.message === 'thread ' + threadId + ' is not materialized yet; thread/turns/list is unavailable before first user message') {
        request.resolve({ data: [], nextCursor: null })
      } else if (error) request?.reject(new Error('Codex request failed'))
      else request?.resolve(result)
    }
    // Never handle server requests such as approvals. The TUI owns these.
    if (!caller && method === 'thread/started' && !threadId) {
      const t = params.thread
      if (!t.ephemeral && !t.parentThreadId && !t.forkedFromId && t.cwd === process.cwd()) {
        threadId = t.id
        original.resolve(t.id)
      }
    }
    if (params?.threadId === threadId && (method === 'thread/closed' ||
        (method === 'thread/status/changed' && params.status?.type === 'notLoaded'))) close()
  })
  try {
    await once(socket, 'open', { signal: AbortSignal.timeout(5000) })
    await call('initialize', { clientInfo: { name: 'agent_workbench', version: '1.0' } })
    socket.send(JSON.stringify({ method: 'initialized' }))
  } catch (error) {
    close()
    throw error
  }

  return {
    name: 'Codex',
    close, disconnected: disconnected.promise, original: original.promise,
    matches(id) { return !closed && !!threadId && threadId === id },
    async read(expected, launching = false) {
      if (!threadId) throw new Error('Missing original thread')
      const { thread } = await call('thread/read', { threadId })
      if (thread.id !== threadId || !['idle', 'active'].includes(thread.status.type) ||
          (caller && (thread.sessionId !== caller || thread.originator !== 'codex-tui' ||
            thread.ephemeral || thread.parentThreadId || thread.forkedFromId || thread.cwd !== process.cwd()))) {
        if (caller) close()
        throw new Error('Original thread unavailable')
      }
      if (caller && launching && thread.status.type !== 'active') throw new Error('Inactive caller')
      const turns = []
      let cursor
      do {
        const page = await call('thread/turns/list', { threadId, cursor, itemsView: 'full', sortDirection: 'asc' })
        turns.push(...page.data)
        cursor = page.nextCursor
      } while (cursor)
      const messages = []
      for (const turn of turns) {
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
      const last = turns.at(-1)
      return {
        threadId, messages, observed: turns.some(t => t.id === expected),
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
