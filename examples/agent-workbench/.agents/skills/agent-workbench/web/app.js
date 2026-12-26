const $ = selector => document.querySelector(selector)
const messages = $('#messages')
const field = $('textarea')
const accessCode = location.hash.slice(1)
history.replaceState(null, '', '/')
// An opener can reuse this tab. Fragment-only navigation does not rerun the script.
window.addEventListener('hashchange', () => { if (location.hash) location.reload() })
let previous, selection, available = false, submitting = false, stopped = false
let access = sessionStorage.getItem('access')

async function post(path, input = {}) {
  const response = await fetch(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + access },
    body: JSON.stringify(input), signal: AbortSignal.timeout(10000)
  })
  if (!response.ok) throw new Error(String(response.status))
  return response.json()
}

function controls() {
  $('#send').disabled = !available || submitting || !field.value.trim()
  $('#action').disabled = !available || submitting || !selection
  $('#hint').textContent = selection
    ? '“' + selection.selection + '”'
    : 'Select part of a reply to turn it into a checklist.'
}

function render(items) {
  const encoded = JSON.stringify(items)
  if (previous === encoded) return
  const atEnd = previous === undefined || document.documentElement.scrollHeight - scrollY - innerHeight < 90
  previous = encoded
  selection = null
  $('#empty').hidden = items.length > 0
  messages.replaceChildren(...items.map(item => {
    const row = document.createElement('article')
    row.className = item.role
    const label = document.createElement('strong')
    label.textContent = item.role === 'user' ? 'You' : $('#thread').dataset.name
    const text = document.createElement('p')
    text.dataset.item = item.id
    text.textContent = item.text
    row.append(label, text)
    return row
  }))
  if (atEnd) scrollTo(0, document.documentElement.scrollHeight)
}

function status(text, allowed = false) {
  available = allowed
  $('#status').textContent = text
  $('#status').dataset.state = allowed ? 'ready' : text === 'Disconnected' ? 'error' : 'busy'
  controls()
}

// One in-flight read. A fresh snapshot recovers missed changes without replaying stale events.
async function refresh() {
  try {
    const state = await post('/state')
    $('#thread').dataset.name = state.agent
    $('#thread').textContent = state.agent + ' · ' + state.threadId.slice(-8)
    render(state.messages)
    $('#error').textContent = state.uncertain ? 'Delivery unknown. Check the terminal before continuing.'
      : state.failed ? 'The last turn stopped. Check the terminal for details.' : ''
    status(state.waiting ? 'Waiting for ' + state.agent : state.busy ? 'Working' : 'Connected', !state.busy)
  } catch (error) {
    stopped = error.message === '403'
    status('Disconnected')
    $('#error').textContent = stopped ? 'Open the workbench again from the original terminal.'
      : 'Reconnecting… Check that the original terminal is still open.'
  }
  if (!stopped) setTimeout(refresh, 600)
}

async function send(input) {
  if (!available || submitting) return
  submitting = true
  $('#delivery').textContent = ''
  controls()
  try {
    await post('/send', { id: crypto.randomUUID(), ...input })
    if (input.text === field.value) field.value = ''
    selection = null
    getSelection().removeAllRanges()
    status('Waiting for ' + $('#thread').dataset.name)
  } catch (error) {
    $('#delivery').textContent = error.message === '409' ? 'Thread busy. Wait for the current turn to finish.'
      : error.message === '400' ? 'Check the message length or select the passage again.'
        : 'Delivery unknown. Check the terminal before resending.'
  } finally {
    submitting = false
    controls()
  }
}

document.addEventListener('selectionchange', () => {
  const range = getSelection()
  const target = range.anchorNode?.parentElement?.closest('.agent p')
  const text = range.toString().trim()
  selection = target && target.contains(range.focusNode) && text ? { item: target.dataset.item, selection: text } : null
  controls()
})
$('#action').onmousedown = event => event.preventDefault()
$('#action').onclick = () => { if (selection) send(selection) }
$('form').onsubmit = event => {
  event.preventDefault()
  if (field.value.trim()) send({ text: field.value })
}
field.oninput = controls
field.onkeydown = event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault()
    $('form').requestSubmit()
  }
}

async function connect() {
  if (accessCode) {
    try {
      access = (await post('/pair', { code: accessCode })).access
      sessionStorage.setItem('access', access)
    } catch {
      status('Disconnected')
      $('#error').textContent = 'Pairing failed. Reopen the workbench from the terminal.'
      return
    }
  }
  await refresh()
}
connect()
