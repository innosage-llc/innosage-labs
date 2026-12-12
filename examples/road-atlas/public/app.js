import { readShape } from './scene.js'
import { mountShape, exampleScene } from './scene-view.js'
import { createGlobe } from './globe.js'
import { demo, places, label, paint, metrics, missingViews } from './visits.js'
import { mountEditor } from './editor.js'
import { mountReplay } from './replay.js'

const $ = (id) => document.getElementById(id)
const escape = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  )
const date = (d) =>
  new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  })
const many = (n, noun) => n + ' ' + noun + (n === 1 ? '' : 's')
const hosted = location.protocol === 'https:'
const pilot = 'https://road-atlas-pilot.innosage-draft.workers.dev/'
const guide = 'https://github.com/innosage-llc/innosage-labs/tree/main/examples/road-atlas'
const docs = guide.replace('/tree/', '/blob/')
const help =
  '<a class="atlas-link" target="_blank" rel="noopener noreferrer" href="' +
  guide +
  '">GitHub · setup &amp; 中文指南 ↗</a>'
const inviteHelp =
  '<p class="join-note">No code? Ask the person who shared this atlas for a contributor invitation. <a class="atlas-link" href="' +
  docs +
  '/INVITE.md" rel="noopener noreferrer" target="_blank">How to request access ↗</a></p>'
const destination = hosted ? 'Shared pilot · invitation only' : 'Local practice · this computer only'
const handoff = hosted
  ? ''
  : '<p class="join-note">This copy has its own accounts. <a class="atlas-link" href="' +
    pilot +
    '#join" target="_blank" rel="noopener noreferrer">Use your invitation on the shared atlas ↗</a></p>'
const empty = { me: null, drives: [], mine: [], queue: [], live: [] }
const modal = $('modal'),
  inside = $('inside')
let state = empty,
  selected,
  current,
  group = [],
  screen = 'map',
  release,
  timer,
  sequence = 0,
  focusDemo = false
let map
let tourRequested = false
// Fragments stay in the browser. A link alone grants no access to a pilot place.
let requestedPlace = /^#place=([a-f0-9-]{36})$/.exec(location.hash)?.[1]
const approved = () => [...state.live, ...(state.neighbors || [])]
const queued = () => [...state.queue, ...(state.neighborQueue || [])]
const titleOf = (v) =>
  escape(v.place?.title || (v.source === 'neighbor' ? 'Simulated neighbor' : 'Unplaced visit'))
const reviewer = () => state.me?.role === 'reviewer'
const sample = () => !state.me || focusDemo
const on = (id, fn) => {
  if ($(id)) $(id).onclick = fence(fn)
}
const each = (attribute, fn) =>
  document.querySelectorAll('[data-' + attribute + ']').forEach((node) => {
    node.onclick = fence(() => fn(node.getAttribute('data-' + attribute)))
  })
function fence(fn) {
  return async (e) => {
    e?.preventDefault()
    const el = e?.currentTarget
    if (el?.dataset.working) return
    if (el) el.dataset.working = '1'
    $('error').textContent = ''
    try {
      await fn()
    } catch (error) {
      if (modal.open) $('error').textContent = error.message
      else notify(error.message)
    } finally {
      if (el) delete el.dataset.working
    }
  }
}

async function api(action, body) {
  const res = await fetch(
    '/api/' + action,
    body === undefined
      ? { cache: 'no-store' }
      : {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(state.me ? { 'X-Atlas-Actor': state.me.id } : {}),
          },
          body: JSON.stringify(body),
        },
  )
  const data = await res.json()
  if (!res.ok) throw new Error(data.error || 'Please try again.')
  return data
}
function notify(message) {
  clearTimeout(timer)
  $('notice').textContent = message
  timer = setTimeout(() => ($('notice').textContent = ''), 4800)
}
function close() {
  modal.querySelector('.close').hidden = false
  release?.()
  release = null
  if (modal.open) modal.close()
  inside.replaceChildren()
  $('error').textContent = ''
}
function dialog(html, wide = false) {
  close()
  modal.className = wide ? 'wide' : ''
  inside.innerHTML = html
  modal.showModal()
  modal.scrollTop = 0
  inside.querySelector('input:not([readonly])')?.focus()
}
modal.querySelector('.close').onclick = close
modal.oncancel = (e) => {
  e.preventDefault()
  if (!$('key')) close()
}

async function sync(force = false) {
  const ticket = ++sequence
  const fresh = await api('state')
  if (ticket !== sequence || $('key')) return
  $('offline').hidden = true
  if (!force && JSON.stringify(fresh) === JSON.stringify(state)) return
  if (fresh.me?.id !== state.me?.id) {
    close()
    focusDemo = false
    screen = 'map'
    current = selected = null
  }
  state = fresh
  if (requestedPlace && state.me) {
    const present = state.live.some((v) => v.place.id === requestedPlace)
    if (!present) notify('This place has no reviewed visits available.')
    selected = present ? requestedPlace : null
    focusDemo = false
    screen = 'map'
    requestedPlace = null
    history.replaceState(null, '', location.pathname)
  }
  render()
}
async function refresh() {
  try {
    await sync(true)
  } catch {
    $('offline').hidden = false
  }
}
function go(target) {
  close()
  screen = target
  render()
  window.scrollTo(0, 0)
}
function render() {
  const me = state.me
  $('edition').textContent = (hosted ? 'Shared pilot' : 'Local practice') + ' · v0.3'
  $('tabs').innerHTML =
    '<button id="map">Explore</button>' +
    (me
      ? '<button id="drives">My drives</button>' +
        (reviewer()
          ? '<button id="review">Review <b>' + (queued().length + sceneQueue().length) + '</b></button>'
          : '')
      : '<button id="learn">How to contribute</button>')
  $(screen)?.setAttribute('aria-current', 'page')
  $('account').innerHTML = me
    ? '<button class="quiet" id="refresh" title="Refresh" aria-label="Refresh">↻</button><button id="profile">@' +
      escape(me.alias) +
      '</button><button class="primary" id="add">＋ Add drive</button>'
    : '<button class="quiet" id="login">Sign in</button><button class="primary" id="join">Join pilot ↗</button>'
  on('map', () => {
    focusDemo = false
    go('map')
  })
  on('review', () => go('review'))
  on('drives', () => go('drives'))
  on('refresh', refresh)
  on('learn', about)
  on('join', () => auth('join'))
  on('login', () => auth('login'))
  on('profile', profile)
  on('add', () => edit())
  $('desk').hidden = screen === 'map'
  $('atlas').hidden = screen !== 'map'
  $('desk').replaceChildren()
  const live = places(state.live)
  $('metrics').textContent = me
    ? live.filter((p) => p.people >= 2 && p.feature === 'crosswalk').length +
      ' of 10 crossings revisited by another contributor'
    : 'Fictional examples · No live driving guidance'
  if (screen === 'map') showMap()
  else if (screen === 'drives') library()
  else if (screen === 'review') review()
}
function select(id) {
  selected = id
  current = null
  showMap()
}
function showMap() {
  group = places(sample() ? demo : state.live)
  const p = group.find((x) => x.id === selected) || group[0]
  selected = p?.id
  if (!map) map = createGlobe($('globe'), select)
  map.update(group, selected)
  $('mode').innerHTML =
    '<span class="signal' +
    (sample() ? ' example' : '') +
    '"></span>' +
    (sample() ? 'Fictional atlas' : 'Pilot atlas') +
    (state.me
      ? '<button id="switch" class="quiet">' + (sample() ? 'Back to pilot' : 'View examples') + '</button>'
      : '')
  on('switch', () => {
    focusDemo = !focusDemo
    select(null)
  })
  $('routes').title = state.neighbors?.length
    ? many(state.neighbors.length, 'reviewed neighbor')
    : 'Explore two simulated routes or open local videos'
  $('browse').textContent = '☷  ' + many(group.length, 'place')
  $('count').textContent =
    many(
      group.reduce((n, x) => n + x.count, 0),
      'visit',
    ) +
    '   /   ' +
    many(new Set(group.flatMap((x) => x.visits.map((r) => r.alias))).size, 'contributor')
  $('browse').disabled = !p
  $('next').disabled = $('prev').disabled = group.length < 2
  if (!p) {
    $('story').innerHTML =
      '<div class="vacant"><span class="eyebrow">Field pilot · 03</span><h1>Start a place history</h1><p>Choose a moment on a drive. Add a location now or later. Once another reviewer approves it, the first pin will appear here.</p><button class="primary" id="first">Add a drive</button> <button id="examples">See examples</button></div>'
    on('examples', () => {
      focusDemo = true
      select(null)
    })
    on('first', () => edit())
    return
  }
  const row = p.visits.find((v) => v.id === current) || p.visits[0]
  current = row.id
  const kicker = sample() ? p.region : 'Approx. ' + p.lat.toFixed(2) + '°, ' + p.lon.toFixed(2) + '°'
  const choices = p.visits
    .map(
      (v) =>
        '<button data-pick="' +
        v.id +
        '" aria-pressed="' +
        (row.id === v.id) +
        '">' +
        '<span class="dot"></span><span><strong>' +
        date(v.day) +
        '</strong><small>@' +
        escape(v.alias) +
        ' · ' +
        context(v) +
        (v.scene?.status === 'approved' ? ' · 3D' : '') +
        '</small></span>' +
        '<span class="badge ' +
        v.condition +
        '">' +
        label[v.condition] +
        '</span></button>',
    )
    .join('')
  $('story').innerHTML =
    '<div class="eyebrow">' +
    escape(kicker) +
    ' &nbsp; / &nbsp; ' +
    label[p.feature] +
    '</div>' +
    '<h1 id="placeTitle">' +
    escape(p.title) +
    '</h1>' +
    '<div class="illustration"><canvas id="art" aria-label="Illustrative artwork from this observation"></canvas>' +
    '<button id="enter"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M7 4v16l13-8Z"/></svg>Enter the street</button>' +
    '<button id="postcard" title="Download illustration" aria-label="Download illustration">↓</button>' +
    '<span>Illustration · ' +
    label[row.light] +
    ' / ' +
    label[row.weather] +
    '</span></div>' +
    '<div class="row spread"><h3>' +
    many(p.count, 'visit') +
    ' · ' +
    many(p.people, 'contributor') +
    '</h3>' +
    (p.count > 1 ? '<button class="link" id="compare">Compare ↗</button>' : '') +
    '</div>' +
    '<div class="history">' +
    choices +
    '</div>' +
    '<div class="hint">' +
    (p.conflict
      ? '<strong>Same-day disagreement. </strong>'
      : p.distinct > 1
        ? '<strong>Visibility varied. </strong>'
        : '') +
    p.gap +
    '</div>' +
    (row.scene?.status === 'approved'
      ? '<button id="openShape" class="full">Explore 3D · @' + escape(row.alias) + ' ↗</button>'
      : '') +
    (sample()
      ? '<button id="try" class="primary full">' +
        (state.me ? 'Back to the shared map' : 'Contribute a drive →') +
        '</button>'
      : '<div class="row" id="placeActions"><button class="primary" id="revisit">Revisit this place</button><button id="share">Copy link</button><button id="export">Export</button></div>')
  paint($('art'), row)
  on('enter', () => enterStreet())
  async function enterStreet(tour = false) {
    const { mountStreet } = await import('./street.js')
    if (modal.open || selected !== p.id || current !== row.id) return
    const example = sample()
    const view = cinema('street-screen')
    try {
      release = mountStreet(view, {
        place: p,
        visit: row,
        example,
        close,
        tour,
        openDrive: () => {
          close()
          replay()
        },
      })
    } catch (error) {
      close()
      throw error
    }
  }
  if (tourRequested && sample() && !modal.open) {
    tourRequested = false
    enterStreet(true).catch(() => notify('Open the street to try again.'))
  }
  each('pick', (id) => {
    current = id
    showMap()
    document.querySelector('[data-pick="' + id + '"]')?.scrollIntoView({ block: 'nearest' })
  })
  on('postcard', () => {
    const card = document.createElement('canvas')
    card.width = 1000
    card.height = 540
    const ctx = card.getContext('2d')
    ctx.fillStyle = '#0c1622'
    ctx.fillRect(0, 0, 1000, 540)
    ctx.drawImage($('art'), 0, 0)
    ctx.font = '30px Georgia'
    ctx.fillStyle = '#f5f5eb'
    ctx.fillText(p.title, 28, 477, 680)
    ctx.font = '17px monospace'
    ctx.fillStyle = '#82ebcc'
    ctx.fillText(
      'ROAD ATLAS  /  ILLUSTRATION' + (sample() ? '  /  FICTIONAL' : '') + '  /  ' + date(row.day),
      28,
      513,
      650,
    )
    ctx.textAlign = 'right'
    ctx.fillText('@' + row.alias, 974, 477, 250)
    ctx.fillText(sample() ? 'Demo' : 'CC BY 4.0', 974, 513)
    card.toBlob((blob) => download(blob, 'road-atlas-illustration.png'))
  })
  on('try', () => {
    if (state.me) {
      focusDemo = false
      select(null)
    } else {
      dialog(
        '<div class="eyebrow">First drive</div><h2>Start with your own recording</h2>' +
          '<p>Open a video and save a private bookmark. Your recordings stay on this device. No account or GPS is needed to try it.</p>' +
          '<button id="guestDrive" class="primary full">Open footage</button>' +
          '<p>Have a pilot invitation? Join to propose an observation for review. The illustrated places are fictional.</p>' +
          '<button id="joinPilot">Join pilot</button>' +
          handoff +
          help,
      )
      on('guestDrive', () => {
        close()
        replay()
      })
      on('joinPilot', () => {
        close()
        auth('join')
      })
    }
  })
  on('openShape', () => shapeDialog(row))
  on('compare', () => compare(p, row))
  on('revisit', () => edit({ place: p }))
  on('share', async () => {
    await navigator.clipboard.writeText(location.origin + '/#place=' + p.id)
    notify('Place link copied. Members must sign in to view it.')
  })
  on('export', () => exportPlace(p))
}
function context(v) {
  return (
    [v.light, v.weather, v.approach]
      .filter((x) => x !== 'unknown')
      .map((k) => label[k])
      .join(' · ') || 'Conditions unknown'
  )
}
function change(i) {
  if (group.length)
    select(group[(group.findIndex((p) => p.id === selected) + i + group.length) % group.length].id)
}
on('prev', () => change(-1))
on('next', () => change(1))
on('plus', () => map.zoom(1.8))
on('minus', () => map.zoom(0.56))
on('home', () => map.home())
on('browse', () => {
  dialog(
    '<div class="eyebrow">' +
      (sample() ? 'Fictional atlas' : 'Pilot atlas') +
      '</div><h2>Find a place</h2>' +
      '<input type="search" id="find" aria-label="Search places" placeholder="Name or feature">' +
      '<label class="request-filter">What could my recording add?' +
      '<select id="needed"><option value="">All places</option><option value="second">Another contributor</option>' +
      '<option value="night">A missing night view</option><option value="rain">A missing rainy view</option>' +
      '<option value="conflict">Another look at a disagreement</option></select></label>' +
      '<small id="matches" role="status"></small><div id="results" class="stack"></div>',
  )
  const filter = () => {
    const q = $('find').value.trim().toLowerCase()
    const needed = $('needed').value
    const matches = group.filter(
      (p) =>
        (!needed || missingViews(p, sample() ? null : state.me.alias).includes(needed)) &&
        [p.title, p.region, label[p.feature]].join(' ').toLowerCase().includes(q),
    )
    $('matches').textContent =
      many(matches.length, 'place') +
      (sample() ? ' · Fictional examples only' : ' · Based on approved reports. Check past recordings.')
    $('results').innerHTML =
      matches
        .map(
          (p) =>
            '<button data-place="' +
            p.id +
            '"><span>' +
            escape(p.title) +
            '<small>' +
            escape(p.region || label[p.feature]) +
            ' · ' +
            p.lat.toFixed(2) +
            '°, ' +
            p.lon.toFixed(2) +
            '°</small></span>' +
            many(p.count, 'visit') +
            '</button>',
        )
        .join('') || '<p>No matching place.</p>'
    each('place', (id) => {
      close()
      select(id)
    })
  }
  $('needed').onchange = filter
  $('find').oninput = filter
  filter()
})
function compare(p, row) {
  const other =
    p.visits.find((v) => v.id !== row.id && v.alias !== row.alias && v.condition !== row.condition) ||
    p.visits.find((v) => v.alias !== row.alias) ||
    p.visits.findLast((v) => v.id !== row.id)
  dialog(
    '<div class="eyebrow">' +
      (sample() ? 'Fictional · ' : '') +
      'Illustrated comparison</div><h2>' +
      escape(p.title) +
      '</h2>' +
      '<div class="pair">' +
      [row, other]
        .map(
          (v, i) =>
            '<section>' +
            '<select aria-label="Visit ' +
            (i + 1) +
            '" id="choice' +
            i +
            '">' +
            p.visits
              .map(
                (o) =>
                  '<option value="' +
                  o.id +
                  '" ' +
                  (o === v ? 'selected' : '') +
                  '>' +
                  date(o.day) +
                  ' · @' +
                  escape(o.alias) +
                  '</option>',
              )
              .join('') +
            '</select>' +
            '<canvas id="view' +
            i +
            '"></canvas><div id="details' +
            i +
            '"></div><div class="pair-shape" id="pairShape' +
            i +
            '"></div></section>',
        )
        .join('') +
      '</div>' +
      '<p id="delta"></p><small>The skyline interprets 32 brightness values. These illustrations do not show the actual road. A different report may reflect weather, direction or judgement.</small>',
    true,
  )
  const actor = state.me?.id
  let turn = 0
  const disposers = new Map()
  function clear() {
    turn++
    for (const stop of disposers.values()) stop()
    disposers.clear()
  }
  release = clear
  function draw() {
    clear()
    const ticket = turn
    const [a, b] = [0, 1].map((i) => {
      const v = p.visits.find((r) => r.id === $('choice' + i).value)
      paint($('view' + i), v)
      $('details' + i).innerHTML = details(v)
      const slot = $('pairShape' + i)
      slot.replaceChildren()
      if (v.scene?.status === 'approved') {
        const button = document.createElement('button')
        button.textContent = 'Explore 3D · @' + v.alias
        slot.append(button)
        button.onclick = fence(async () => {
          const { bits } = await api('readScene', { id: v.id, base: v.revision, offer: v.scene.offer })
          if (ticket !== turn || !button.isConnected || actor !== state.me?.id) return
          disposers.set(i, mountShape(slot, bits))
          const status = document.createElement('small')
          status.textContent = 'Independent scale and angle · Pilot viewing only'
          slot.append(status)
        })
      }
      return v
    })
    const days = Math.abs(Date.parse(a.day) - Date.parse(b.day)) / 86400000
    $('delta').textContent =
      a === b
        ? 'Choose a different visit for comparison.'
        : (days === 0 ? 'Same day' : many(days, 'day') + ' apart') +
          ' · ' +
          (a.alias === b.alias ? 'Same contributor' : 'Two contributors') +
          ' · ' +
          (a.condition === 'uncertain' || b.condition === 'uncertain'
            ? 'Inconclusive'
            : a.condition === b.condition
              ? 'Matching visibility reports'
              : 'Different visibility reports')
  }
  $('choice0').onchange = $('choice1').onchange = draw
  draw()
}
function download(blob, name) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 3000)
}
async function exportPlace(p) {
  const fresh = await api('state')
  const rows = fresh.live.filter((v) => v.place.id === p.id)
  if (!rows.length) throw new Error('No reviewed visits remain for this place.')
  const data = {
    schema: 'road-atlas/1',
    license: 'CC-BY-4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    credit: 'Road Atlas and the alias on each observation',
    source: location.origin,
    precisionDegrees: 0.01,
    scope:
      'Structured reports and abstract brightness profiles only. No source media. Unsuitable for navigation.',
    observations: rows.map(({ scene, ...visit }) => visit),
  }
  download(
    new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
    'road-atlas-' + p.id + '.json',
  )
}

function auth(mode, afterSignIn) {
  const join = mode === 'join'
  dialog(
    '<div class="eyebrow">' +
      destination +
      '</div><h2>' +
      (join ? 'Join Road Atlas' : 'Welcome back') +
      '</h2>' +
      handoff +
      '<form id="auth">' +
      (join
        ? '<p>Choose a group alias. Server records have no automatic expiry. Withdraw visits in My drives or ask your inviter privately for help.</p>' +
          '<label>Contributor alias<input id="alias" required minlength="3" maxlength="24" placeholder="e.g. skylark" autocomplete="off"></label>' +
          '<label>Invitation code<input id="invite" type="password" required autocomplete="off"></label>'
        : '<label>Private access key<input id="access" type="password" required autocomplete="current-password"></label>') +
      '<button id="enroll" class="primary full">' +
      (join ? 'Create account' : 'Sign in') +
      '</button></form>' +
      '<button class="link" id="toggle">' +
      (join ? 'Already joined? Sign in' : 'Have a code? Join pilot') +
      '</button>' +
      (join && hosted ? inviteHelp : ''),
  )
  on('toggle', () => auth(join ? 'login' : 'join', afterSignIn))
  $('auth').onsubmit = fence(async () => {
    const data = await api(
      mode,
      join
        ? { invite: $('invite').value.trim(), alias: $('alias').value.trim() }
        : { key: $('access').value.trim() },
    )
    if (join) {
      sequence++
      close()
      state = empty
      keyCard(data.key, afterSignIn)
    } else {
      close()
      await sync(true)
      if (afterSignIn && state.me) afterSignIn()
      else if (location.hash === '#review' && reviewer()) go('review')
    }
  })
}
function keyCard(key, afterSignIn) {
  dialog(
    '<div class="eyebrow">Shown once</div><h2>Keep your access key</h2>' +
      '<p>Save this in a password manager. You need it to sign in on other devices. Anyone with this key controls your account.</p>' +
      '<input id="key" readonly aria-label="Your private access key">' +
      '<div class="row"><button id="copy">Copy key</button><button id="saved" class="primary">I saved it</button></div>',
  )
  modal.querySelector('.close').hidden = true
  $('key').value = key
  on('copy', async () => {
    await navigator.clipboard.writeText(key)
    $('copy').textContent = 'Copied'
  })
  const finish = async () => {
    close()
    await refresh()
    if (state.me) afterSignIn?.()
  }
  on('saved', finish)
}
function profile() {
  dialog(
    '<div class="eyebrow">' +
      state.me.role +
      '</div><h2>@' +
      escape(state.me.alias) +
      '</h2>' +
      '<p>Your session lasts seven days. Sign out on shared devices. Replacing a key ends other sessions immediately.</p>' +
      '<div class="stack"><button id="out">Sign out here</button><button id="all">Sign out everywhere</button>' +
      '<button id="rotate">Replace access key</button></div>',
  )
  async function logout(action) {
    await api(action, {})
    // Ignore authenticated snapshots that began before sign-out completed.
    sequence++
    close()
    state = empty
    screen = 'map'
    focusDemo = false
    render()
  }
  on('out', () => logout('logout'))
  on('all', () => logout('logoutAll'))
  on('rotate', () => {
    dialog(
      '<h2>Replace key</h2><label>Current access key<input id="oldKey" type="password" autocomplete="off"></label>' +
        '<button id="replace" class="primary">Revoke old key and other sessions</button>',
    )
    on('replace', async () => keyCard((await api('rotateKey', { key: $('oldKey').value.trim() })).key))
  })
}
function edit(options = {}) {
  dialog('', true)
  release = mountEditor(inside, {
    ...options,
    state,
    api,
    cancel: close,
    done: async (v) => {
      close()
      screen = 'drives'
      focusDemo = false
      await refresh()
      notify(v.status === 'pending' ? 'Submitted for independent review.' : 'Saved to your private drives.')
    },
  })
}
function details(v) {
  return (
    '<div class="report"><strong>' +
    label[v.feature] +
    ' · ' +
    label[v.condition] +
    '</strong>' +
    '<span>' +
    context(v) +
    '</span><span>' +
    label[v.source] +
    (v.place ? ' · ' + v.place.lat.toFixed(2) + '°, ' + v.place.lon.toFixed(2) + '°' : '') +
    ' · v' +
    v.revision +
    '</span></div>'
  )
}
function confirmAction(title, message, action, body) {
  dialog(
    '<h2>' +
      escape(title) +
      '</h2><p>' +
      escape(message) +
      '</p><div class="row"><button id="back">Cancel</button><button id="confirm" class="danger">Confirm</button></div>',
  )
  on('back', close)
  on('confirm', async () => {
    await api(action, body)
    close()
    await sync(true)
    notify('Done.')
  })
}
function shapeDialog(v, adding = false, example = false) {
  const actor = state.me?.id
  const owner = !example && state.mine.some((m) => m.id === v.id)
  const pending = v?.scene?.status === 'pending'
  const reviewing = !example && !adding && pending && reviewer() && !owner
  const remove = !example && !adding && (owner || reviewer()) && !reviewing
  const ref = adding || example ? null : { id: v.id, base: v.scene.revision, offer: v.scene.offer }
  const place = example ? 'Fictional crossing' : titleOf(v)
  const title = example
    ? 'Fictional example · generated grid'
    : adding
      ? 'Local preview · nothing sent'
      : pending
        ? 'Awaiting separate review'
        : 'Reviewed · Pilot viewing only'
  const contextLine = example
    ? 'Generated scene · Example only'
    : '@' + escape(v.alias) + ' · ' + date(v.day) + ' · ' + context(v) + ' · v' + (ref?.base ?? v.revision)
  dialog(
    '<div class="eyebrow">' +
      title +
      '</div><h2>' +
      place +
      '</h2><small>' +
      contextLine +
      '</small>' +
      (adding
        ? '<p>Select <b>Scene.atlas-shape.json</b> for this drive at ' +
          v.moment +
          ' s. <a class="atlas-link" href="' +
          docs +
          '/MODEL.md" rel="noopener noreferrer" target="_blank">Build from my video ↗</a></p>' +
          '<input type="file" id="shapeFile" accept=".json" aria-label="Choose local 3D grid">'
        : '') +
      '<div id="shapeStage"></div><div id="shapeControls" hidden>' +
      '<p>Drag to rotate. Blue to gold shows relative height. Missing dots are unknown. No measured distances or alignment across visits.</p>' +
      (example
        ? '<p>This illustrates what members can explore after review. Build a private color model from your own video, then decide whether to share a coarse grid.</p>' +
          '<a class="atlas-link" href="' +
          docs +
          '/MODEL.md" rel="noopener noreferrer" target="_blank">Build my own scene ↗</a>'
        : '<p>The grid contains no photos, sound, camera path or GPS. Geometry and the attached visit can reveal a place. No redistribution or separate download rights. Saved copies cannot be recalled.</p>') +
      (adding
        ? '<label class="shape-permission"><input type="checkbox" id="shapeConsent">I checked this exact grid for sensitive details, have permission and authorize pilot storage, reviewer access and viewing by members after approval.</label>' +
          '<button type="button" id="sendShape" disabled class="primary">Submit 3D for review</button>'
        : '') +
      (reviewing
        ? '<p>Check for recognizable private places, sensitive structures, wrong locations and misleading geometry. Return if unsure.</p><div class="row"><button class="primary" id="allowShape">Approve 3D</button><button id="returnShape">Return and delete</button></div>'
        : '') +
      (remove ? '<button class="danger" id="removeShape">Remove 3D</button>' : '') +
      '</div>',
    true,
  )
  const stage = $('shapeStage'),
    controls = $('shapeControls')
  let revision = 0,
    bits,
    dispose
  const active = () => stage.isConnected && state.me?.id === actor
  function preview(value) {
    bits = value
    dispose = mountShape(stage, bits)
    controls.hidden = false
  }
  release = () => {
    revision++
    dispose?.()
  }
  if (example) return preview(exampleScene())
  const finish = async (action, body) => {
    if (!active()) return
    const token = ++revision
    if (adding) $('shapeFile').disabled = true
    try {
      await api(action, body)
    } finally {
      if (active() && adding) $('shapeFile').disabled = false
    }
    if (!active() || token !== revision) return
    close()
    await refresh()
    notify(
      adding
        ? '3D submitted for independent review.'
        : action === 'reviewScene' && body.decision === 'approve'
          ? 'Approved 3D is available on the map.'
          : '3D removed from the pilot.',
    )
  }
  if (adding) {
    const drive = state.drives.find((d) => d.id === v.driveId)
    const input = $('shapeFile')
    input.onchange = async () => {
      const ticket = ++revision
      dispose?.()
      bits = null
      controls.hidden = true
      $('shapeConsent').checked = false
      $('sendShape').disabled = true
      $('error').textContent = ''
      const file = input.files[0]
      if (!file) return
      try {
        if (!file.name.endsWith('.atlas-shape.json') || file.size > 6144)
          throw new Error('Choose only Scene.atlas-shape.json from the model folder.')
        const value = await file.text()
        if (active() && ticket === revision) preview(readShape(value, drive, v))
      } catch (error) {
        if (active() && ticket === revision) $('error').textContent = error.message
      }
    }
    $('shapeConsent').onchange = () => {
      $('sendShape').disabled = !bits || !$('shapeConsent').checked
    }
    on('sendShape', () => {
      if (bits && $('shapeConsent').checked)
        return finish('offerScene', {
          id: v.id,
          base: v.revision,
          bits,
          consent: true,
          license: 'pilot-view-v1',
        })
    })
    return
  }
  on('allowShape', () => finish('reviewScene', { ...ref, decision: 'approve' }))
  on('returnShape', () => finish('reviewScene', { ...ref, decision: 'return' }))
  on('removeShape', () =>
    confirmAction(
      'Remove 3D from this visit?',
      'This deletes the grid for future viewers. The visit stays on the map. Previously saved copies cannot be recalled.',
      'removeScene',
      ref,
    ),
  )
  stage.textContent = 'Loading geometry…'
  return api('readScene', ref)
    .then((result) => {
      if (active()) preview(result.bits)
    })
    .catch((error) => {
      if (active()) {
        stage.textContent = 'Scene unavailable. Refresh the map.'
        $('error').textContent = error.message
      }
    })
}

function library() {
  const mine = state.mine
  const find = (id) => mine.find((v) => v.id === id)
  $('desk').innerHTML =
    '<div class="eyebrow">Only you</div><h1>My drives</h1><button id="myRoutes">⇄ Explore neighbor drives</button>' +
    '<p>Reopen a visit for GPS or corrections. Approval of a replacement removes any attached 3D. After visit approval, optionally add a <a class="atlas-link" href="' +
    docs +
    '/MODEL.md" target="_blank" rel="noopener noreferrer">coarse 3D scene ↗</a> for separate review.</p>' +
    (state.drives
      .map((d) => {
        const rows = mine.filter((v) => v.driveId === d.id)
        return (
          '<article class="card"><div class="row spread"><h3>Drive ' +
          d.id.slice(0, 8) +
          ' · ' +
          many(d.cameras, 'view') +
          ' · ' +
          d.duration +
          ' s</h3>' +
          '<button data-another="' +
          d.id +
          '">＋ Add moment</button></div>' +
          (rows
            .map(
              (v) =>
                '<section class="record"><div><span class="eyebrow">' +
                escape(v.status) +
                (v.reason ? ' · ' + escape(v.reason) : '') +
                (v.publishedRevision ? ' · v' + v.publishedRevision + ' shared' : '') +
                '</span><h2>' +
                titleOf(v) +
                '</h2>' +
                '<strong>' +
                date(v.day) +
                ' · ' +
                v.moment +
                ' s</strong>' +
                details(v) +
                '</div>' +
                '<div class="row"><button data-edit="' +
                v.id +
                '">Edit / add GPS</button><button data-history="' +
                v.id +
                '">History</button>' +
                (v.scene
                  ? '<button data-ownshape="' + v.id + '">3D · ' + v.scene.status + '</button>'
                  : v.status === 'approved'
                    ? '<button data-addshape="' + v.id + '">Add 3D</button>'
                    : '') +
                '<button class="quiet danger" data-withdraw="' +
                v.id +
                '">Withdraw</button></div></section>',
            )
            .join('') ||
            '<p>There are no visits on this drive.</p><button class="danger" data-delete="' +
              d.id +
              '">Delete drive</button>') +
          '</article>'
        )
      })
      .join('') ||
      '<div class="card"><h2>Keep a moment from your next drive</h2><p>Choose up to four clips from the same trip. GPS can come later.</p><button id="start" class="primary">Choose a drive</button></div>')
  on('myRoutes', routes)
  on('start', () => edit())
  each('addshape', (id) => shapeDialog(find(id), true))
  each('ownshape', (id) => shapeDialog(approved().find((r) => r.id === id)))
  each('another', (id) => edit({ drive: state.drives.find((d) => d.id === id) }))
  each('edit', (id) => edit({ visit: find(id) }))
  each('withdraw', (id) =>
    confirmAction(
      'Withdraw this visit?',
      'This erases all versions from the active database, map and future exports. Existing downloads cannot be recalled.',
      'withdraw',
      { id, base: find(id).revision },
    ),
  )
  each('delete', (driveId) =>
    confirmAction(
      'Delete drive record?',
      'Remove its fingerprint and registration. This leaves your original files untouched.',
      'deleteDrive',
      { driveId },
    ),
  )
  each('history', async (id) => {
    const { history } = await api('history', { id })
    dialog(
      '<div class="eyebrow">Private revisions</div><h2>Visit history</h2><p>Restoring starts a new edit. Save or submit it to keep the change.</p>' +
        history
          .map(
            (v, i) =>
              '<section class="revision"><h3>v' +
              v.revision +
              ' · ' +
              escape(v.status) +
              (v.publishedRevision === v.revision ? ' · Shared' : '') +
              '</h3>' +
              '<p>' +
              date(v.day) +
              ' · ' +
              titleOf(v) +
              ' · ' +
              v.moment +
              ' s</p>' +
              details(v) +
              (i ? '<button data-restore="' + i + '">Restore this version</button>' : '') +
              '</section>',
          )
          .join(''),
    )
    each('restore', (i) => edit({ visit: history[0], restore: history[i] }))
  })
}
function progress() {
  const stats = metrics(state.live)
  const data = [
    [stats.revisited + ' / 10', 'Crossings with 2+ contributors'],
    [stats.medianDays == null ? '—' : stats.medianDays + ' d', 'Median to independent revisit'],
    [stats.conflicts, 'Places with same-day disagreement'],
    [stats.returning, 'Contributors on multiple dates'],
  ]
  return (
    '<section class="scoreboard" aria-label="Field trial progress">' +
    data.map(([value, name]) => '<div><b>' + value + '</b><small>' + name + '</small></div>').join('') +
    '</section>'
  )
}

function sceneQueue() {
  return approved().filter((v) => v.scene?.status === 'pending' && !state.mine.some((m) => m.id === v.id))
}
function review() {
  const card = (v, pending) => {
    const match = !v.place ? [] : state.live.filter((r) => r.place.id === v.place.id)
    const nearby = !v.place
      ? []
      : state.live.filter(
          (r) =>
            r.place.id !== v.place.id &&
            r.feature === v.feature &&
            Math.abs(r.place.lat - v.place.lat) < 0.011 &&
            Math.abs(r.place.lon - v.place.lon) < 0.011,
        )
    return (
      '<article class="card record"><div><span class="eyebrow">' +
      escape(v.alias) +
      ' · ' +
      date(v.day) +
      '</span><h2>' +
      titleOf(v) +
      '</h2>' +
      details(v) +
      (!v.place
        ? '<small>Simulated pairing only · no location, revisit credit or map export.</small>'
        : pending
          ? '<small>' +
            many(match.length, 'visit') +
            ' here' +
            (nearby.length
              ? ' · Nearby, separate places include ' +
                escape(
                  nearby
                    .slice(0, 3)
                    .map((r) => r.place.title)
                    .join(', '),
                )
              : '') +
            '</small>'
          : '') +
      '</div><div class="row">' +
      (pending
        ? '<button data-approve="' +
          v.id +
          '" class="primary">Approve</button><button data-return="' +
          v.id +
          '">Return</button>'
        : (v.scene?.status === 'approved' ? '<button data-checkshape="' + v.id + '">View 3D</button>' : '') +
          '<button class="danger" data-remove="' +
          v.id +
          '">' +
          (v.place ? 'Remove from map' : 'Remove from neighbors') +
          '</button>') +
      '</div></article>'
    )
  }
  $('desk').innerHTML =
    '<div class="eyebrow">' +
    destination +
    '</div><h1>Review</h1>' +
    handoff +
    '<div class="row"><button id="makeInvite">Invite contributor</button><button id="makeReviewer">Invite reviewer</button><button id="members">Manage access</button></div>' +
    progress() +
    '<p>Check the place, feature, privacy and possible duplicates. Confirm ambiguous matches with the contributor. Approval shares a report with the pilot. Only placed reports can be exported. It does not verify road conditions.</p>' +
    '<h3>Awaiting review · ' +
    queued().length +
    '</h3>' +
    (queued()
      .map((v) => card(v, true))
      .join('') || '<p>No submissions from other drivers.</p>') +
    (sceneQueue().length
      ? '<h3>3D for separate review · ' +
        sceneQueue().length +
        '</h3>' +
        sceneQueue()
          .map(
            (v) =>
              '<button data-checkshape="' +
              v.id +
              '">Review 3D · ' +
              titleOf(v) +
              ' · @' +
              escape(v.alias) +
              '</button>',
          )
          .join('')
      : '') +
    '<h3>On the map · ' +
    state.live.length +
    '</h3>' +
    state.live.map((v) => card(v, false)).join('') +
    (state.neighbors?.length
      ? '<h3>Simulated neighbors · ' +
        state.neighbors.length +
        '</h3>' +
        state.neighbors.map((v) => card(v, false)).join('')
      : '')
  each('checkshape', (id) => shapeDialog(approved().find((v) => v.id === id)))
  async function invite(role) {
    const { invite, id } = await api('invite', { role })
    dialog(
      '<div class="eyebrow">One use · Seven days · ' +
        id.slice(0, 8) +
        '</div><h2>Invite a ' +
        role +
        '</h2>' +
        '<p>Send this code privately with the site address. ' +
        (role === 'reviewer'
          ? 'Reviewers can publish, remove reports and issue invitations.'
          : 'Contributors can add visits and browse all reviewed reports.') +
        '</p>' +
        '<input id="inviteCode" aria-label="Invitation" readonly><div class="row"><button id="copy">Copy code</button><button class="primary" id="shareInvite">Copy invitation</button></div>',
    )
    $('inviteCode').value = invite
    on('shareInvite', async () => {
      await navigator.clipboard.writeText(
        'Join the Road Atlas pilot as a ' +
          role +
          ' at ' +
          location.origin +
          '/#join. Enter the one-time code below within seven days. Keep your access key private. Try the fictional street first at ' +
          location.origin +
          '/#tour. Originals stay on your device. Records have no automatic expiry. Contact your inviter privately for removal.\n\n' +
          invite,
      )
      $('shareInvite').textContent = 'Invitation copied'
    })
    on('copy', async () => {
      await navigator.clipboard.writeText(invite)
      $('copy').textContent = 'Copied'
    })
  }
  on('members', access)
  on('makeInvite', () => invite('contributor'))
  on('makeReviewer', () => confirmInvite())
  function confirmInvite() {
    dialog(
      '<h2>Invite a reviewer?</h2><p>This role can approve other people’s visits, take down reports and issue invitations. Give it only to a trusted co-organizer.</p><button id="confirm" class="primary">Create reviewer invite</button>',
    )
    on('confirm', () => invite('reviewer'))
  }
  async function decide(v, decision, reason = '') {
    await api('review', { id: v.id, base: v.revision, decision, reason })
    close()
    await sync(true)
    notify(
      decision === 'approve'
        ? v.place
          ? 'Visit added to the map.'
          : 'Drive added to simulated neighbors.'
        : decision === 'return'
          ? 'Sent back to the contributor.'
          : v.place
            ? 'Visit removed from the map.'
            : 'Drive removed from simulated neighbors.',
    )
  }
  each('approve', (id) =>
    decide(
      queued().find((v) => v.id === id),
      'approve',
    ),
  )
  for (const action of ['return', 'remove'])
    each(action, (id) => {
      const v = (action === 'return' ? queued() : approved()).find((x) => x.id === id)
      dialog(
        '<h2>' +
          (action === 'return'
            ? 'Return to contributor'
            : v.place
              ? 'Remove from map'
              : 'Remove from neighbors') +
          '</h2><p>' +
          titleOf(v) +
          ' · v' +
          v.revision +
          (action === 'remove' ? '. This also cancels any newer pending review.' : '') +
          '</p>' +
          '<label>Reason<select id="reason"><option value="location">Check location</option><option value="quality">Quality</option><option value="privacy">Privacy</option><option value="duplicate">Duplicate</option><option value="other">Other</option></select></label><button id="confirm">Confirm</button>',
      )
      on('confirm', () => decide(v, action, $('reason').value))
    })
}
async function access() {
  const { members, invites } = await api('members', {})
  const founder = members[0]
  dialog(
    '<div class="eyebrow">Pilot administration</div><h2>Manage access</h2>' +
      '<h3>Members</h3>' +
      members
        .map((member) => {
          const locked =
            member.id === state.me.id ||
            member.id === founder.id ||
            (member.role === 'reviewer' && state.me.id !== founder.id)
          return (
            '<div class="row spread"><span>@' +
            escape(member.alias) +
            '<small>' +
            member.role +
            (member.disabled ? ' · Suspended' : '') +
            '</small></span>' +
            (locked
              ? ''
              : '<button data-member="' +
                member.id +
                '">' +
                (member.disabled ? 'Reinstate' : 'Suspend') +
                '</button>') +
            '</div>'
          )
        })
        .join('') +
      '<h3>Unused invitations</h3>' +
      (invites
        .map(
          (i) =>
            '<div class="row spread"><span>' +
            i.role +
            ' · ' +
            i.id.slice(0, 8) +
            '<small>Expires ' +
            new Date(i.expires).toLocaleString() +
            '</small></span><button data-revoke="' +
            i.id +
            '">Revoke</button></div>',
        )
        .join('') || '<small>No outstanding codes.</small>'),
  )
  each('revoke', (id) =>
    confirmAction('Revoke invite?', 'This unused code will stop working immediately.', 'revoke', {
      id,
      kind: 'invite',
    }),
  )
  each('member', (id) => {
    const m = members.find((x) => x.id === id)
    if (m.disabled)
      confirmAction(
        'Reinstate @' + m.alias + '?',
        'The account can sign in again with its existing key.',
        'reinstate',
        { id },
      )
    else
      confirmAction(
        'Suspend @' + m.alias + '?',
        'This ends their sessions and cancels outstanding invitations they issued. Reviewed visits remain available until removed separately.',
        'revoke',
        { kind: 'member', id },
      )
  })
}

function about() {
  dialog(
    '<div class="eyebrow">Road Atlas · Pilot</div><h2>What changed on your route?</h2>' +
      '<p><strong>Explore.</strong> Rotate the globe or open the place list. Compare visits from different days. The illustrations interpret the light in each clip. They are artwork, never evidence of street geometry.</p>' +
      '<p><strong>Join.</strong> Ask a pilot reviewer for a single-use code. Save your access key. After parking, select one to four simultaneous videos and mark a moment.</p>' +
      '<p><strong>Neighbor drives.</strong> Switch at matching progress on a clearly marked simulation. When you supply GPS, only recorded tracks appear. Simulations never count as a revisit.</p>' +
      '<p><strong>Add context later.</strong> Save a private visit now, then add a GPX, CSV or JSON track in My drives. You can also place a pin by hand or revisit an existing place.</p>' +
      '<p><strong>Share with care.</strong> Your drive fingerprint, duration and structured records are stored on the server. Precise tracks, source clips and audio stay with you. Use an alias and avoid sensitive locations. Dates and coarse pins can still identify you.</p>' +
      '<p>Another reviewer must approve each contribution. Participants can download the shared record under CC BY 4.0. Withdrawal stops future distribution here. Prior copies remain. Never use these observations to guide driving.</p>' +
      '<button id="previewShape">Rotate a fictional 3D example ↗</button>' +
      '<small>Land outlines by Natural Earth · 1:110m</small>' +
      handoff +
      help,
  )
  on('previewShape', () => shapeDialog(null, false, true))
}
function cinema(kind) {
  dialog('')
  modal.className = 'cinema ' + kind
  modal.querySelector('.close').hidden = true
  return inside
}
function replay() {
  release = mountReplay(cinema('local-screen'), { close })
}
async function routes() {
  const [{ mountRoutes }] = await Promise.all([import('./routes.js'), state.me ? sync() : null])
  if (modal.open) return
  release = mountRoutes(cinema('routes-screen'), {
    visits: state.neighbors || [],
    placedDrives: state.drives.filter((d) => d.hasPlacement).map((d) => d.fingerprint),
    close: () => {
      close()
      if (location.hash === '#routes') history.replaceState(null, '', location.pathname)
    },
    contribute: (options) => (state.me ? edit(options) : auth('join', () => edit(options))),
    openShape: (v) => shapeDialog(v),
  })
}
on('routes', routes)
on('replay', replay)
on('about', about)
window.addEventListener('hashchange', () => {
  if (location.hash === '#routes' && !modal.open) return routes()
  const id = /^#place=([a-f0-9-]{36})$/.exec(location.hash)?.[1]
  if (!id || modal.open) return
  requestedPlace = id
  refresh()
})
document.querySelector('.brand').onclick = (e) => {
  e.preventDefault()
  go('map')
}
render()
refresh().then(() => {
  if (modal.open) return
  if (requestedPlace && !state.me) return auth('login')
  if (location.hash === '#tour') {
    focusDemo = true
    tourRequested = true
    current = selected = null
    showMap()
  } else if (location.hash === '#shape') shapeDialog(null, false, true)
  else if (location.hash === '#open') replay()
  else if (location.hash === '#routes') routes()
  else if (location.hash === '#join' && !state.me) auth('join')
  else if (location.hash === '#review') {
    if (reviewer()) go('review')
    else if (!state.me) auth('login')
  }
})
setInterval(() => {
  if (!document.hidden && !modal.open && state.me) sync().catch(() => ($('offline').hidden = false))
}, 20000)
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && !modal.open) sync().catch(() => ($('offline').hidden = false))
})
