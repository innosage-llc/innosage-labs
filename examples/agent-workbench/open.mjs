// This short-lived command runs inside the invoking Codex turn.
import { createConnection } from 'node:net'

const { AGENT_WORKBENCH_SOCKET: path, CODEX_THREAD_ID: id } = process.env
if (!path || !id) {
  console.error('No workbench launcher in this session. Start with npm start in the example.')
  process.exit(1)
}
const socket = createConnection(path, () => socket.write(id + '\n'))
socket.setTimeout(20000, () => socket.destroy())
let result = ''
socket.on('data', chunk => { result += chunk })
socket.on('error', () => {})
socket.on('close', () => {
  if (result === 'connected') console.log('Workbench connected.')
  else {
    console.error('Workbench unavailable. Check the original terminal, browser and local socket access.')
    process.exitCode = 1
  }
})
