import { request } from 'node:http'

// Codex's control socket speaks WebSocket over Unix. Use Node's built-in
// WebSocket for framing and its Undici dispatcher hook for the HTTP upgrade.
// No TCP listener, network proxy, third-party package or port forwarding.
export function unixWebSocket(socketPath) {
  let transport
  const dispatcher = {
    dispatch({ headers }, handler) {
      const req = request({
        socketPath, agent: false,
        headers: { ...headers, Connection: 'Upgrade', Upgrade: 'websocket' }
      })
      const controller = { abort: () => req.destroy() }
      handler.onRequestStart?.(controller)
      handler.onConnect?.(controller.abort)
      req.once('socket', socket => { transport = socket })
      req.once('upgrade', (response, socket, head) => {
        if (head.length) socket.unshift(head)
        const { statusCode, rawHeaders, headers } = response
        // Node 22 and newer Undici versions use different dispatcher callbacks.
        if (handler.onUpgrade) handler.onUpgrade(statusCode, rawHeaders, socket)
        else handler.onRequestUpgrade({ ...controller, rawHeaders }, statusCode, headers, socket)
      })
      req.once('response', response => {
        response.destroy()
        req.destroy(new Error('Codex refused the upgrade'))
      })
      req.once('error', error => {
        if (handler.onError) handler.onError(error)
        else handler.onResponseError(controller, error)
      })
      req.end()
      return true
    }
  }
  const socket = new WebSocket('ws://localhost/', { dispatcher })
  return { socket, destroy() { transport?.destroy() } }
}
