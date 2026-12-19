import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const hash = data => createHash('sha256').update(data).digest('hex')
const png = Buffer.from('89504e470d0a1a0a', 'hex')
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const stateId = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/
const gitCommit = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const uploadChunkSize = 256_000

function field(value, name) {
  if (typeof value !== 'string' || !value.trim() || value.length > 180 || /[\r\n]/.test(value)) {
    throw new Error('Expected one line of text for ' + name)
  }
  return value.trim()
}

function readCapture(directory, state, scale) {
  const id = field(state.id, 'state ID')
  if (!stateId.test(id) || id.length > 80) throw new Error('Invalid state ID: ' + id)
  const file = realpathSync(resolve(directory, field(state.png, 'PNG path')))
  const fromDirectory = relative(directory, file)
  if (fromDirectory === '..' || fromDirectory.startsWith('../') || fromDirectory.startsWith('..\\') ||
      isAbsolute(fromDirectory)) {
    throw new Error('Keep each capture in the spec directory: ' + id)
  }
  const bytes = readFileSync(file)
  if (bytes.length < 33 || !bytes.subarray(0, 8).equals(png) ||
      bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR') {
    throw new Error('Expected a simulator PNG, emulator PNG or browser PNG for ' + id)
  }
  const width = bytes.readUInt32BE(16)
  const height = bytes.readUInt32BE(20)
  if (!width || !height) throw new Error('Empty PNG dimensions for ' + id)
  if (!Number.isFinite(width / scale) || !Number.isFinite(height / scale)) {
    throw new Error('Invalid display dimensions for ' + id)
  }
  return {
    state: { id, label: field(state.label, 'state label'), width, height, scale, sha256: hash(bytes) },
    bytes,
  }
}

// Structured evidence is an opt-in web contract. Legacy plans remain byte-stable.
function webCoverage(spec, states) {
  if (spec.coverage === undefined) {
    if (spec.states.some(state => state.evidence !== undefined)) {
      throw new Error('Use coverage to classify all captures and list uncovered states')
    }
    return null
  }
  if (!spec.coverage || typeof spec.coverage !== 'object' || Array.isArray(spec.coverage)) {
    throw new Error('Expected a web coverage object')
  }
  const unexpected = Object.keys(spec.coverage).find(key => !['uncovered', 'motion'].includes(key))
  if (unexpected) throw new Error('Unknown coverage field: ' + unexpected)
  const byId = new Map(states.map(state => [state.id, state]))
  const captureOrder = new Map(states.map((state, index) => [state.id, index]))
  const used = new Set(byId.keys())
  const motionFrames = new Set()
  function uniqueId(value, name) {
    const id = field(value, name)
    if (!stateId.test(id) || id.length > 80 || used.has(id)) throw new Error('Invalid or duplicate ' + name + ': ' + id)
    used.add(id)
    return id
  }
  function entries(name) {
    const rows = spec.coverage[name]
    if (rows === undefined) return []
    if (!Array.isArray(rows)) throw new Error('Expected a coverage array for ' + name)
    return rows
  }
  for (const [index, state] of states.entries()) {
    const input = spec.states[index].evidence
    if (!input || !['observed', 'replayed'].includes(input.kind)) {
      throw new Error('Classify captured state as observed or replayed: ' + state.id)
    }
    if (input.kind === 'observed' && input.reason !== undefined) {
      throw new Error('Use a replay reason only for replayed states: ' + state.id)
    }
    state.evidence = { kind: input.kind,
      ...(input.kind === 'replayed' ? { reason: field(input.reason, 'replay reason') } : {}) }
    if (input.kind === 'replayed') state.label = 'Replay · ' + state.label
  }
  const uncovered = entries('uncovered').map(row => ({
    id: uniqueId(row?.id, 'uncovered state ID'),
    label: field(row?.label, 'uncovered state label'),
    reason: field(row?.reason, 'uncovered state reason'),
  }))
  const motion = entries('motion').map(group => {
    const id = uniqueId(group?.id, 'motion sequence ID')
    const trigger = field(group.trigger, 'motion trigger')
    if (!Array.isArray(group.frames) || group.frames.length < 2) {
      throw new Error('Name at least two timed motion frames: ' + id)
    }
    const first = byId.get(group.frames[0]?.stateId)
    function matched(stateId, role) {
      const state = byId.get(stateId)
      if (!state || !first || motionFrames.has(state.id) ||
          ['fixture', 'width', 'height', 'scale'].some(key => state[key] !== first[key])) {
        throw new Error('Use distinct matching captures for ' + role + ': ' + id)
      }
      motionFrames.add(state.id)
      return state
    }
    let last = -1, lastIndex = -1
    const hashes = new Set()
    const frames = group.frames.map(frame => {
      const state = matched(frame?.stateId, 'motion frames')
      if (!Number.isSafeInteger(frame.ms) || frame.ms <= last || hashes.has(state.sha256)) {
        throw new Error('Use increasing nonnegative milliseconds and distinct frame images: ' + id)
      }
      const index = captureOrder.get(state.id)
      if (index <= lastIndex) throw new Error('List motion captures in playback order: ' + id)
      lastIndex = index
      last = frame.ms
      hashes.add(state.sha256)
      state.label += ' · +' + frame.ms + ' ms'
      return { stateId: state.id, ms: frame.ms }
    })
    const reduced = group.reducedMotion
    if (!reduced || (reduced.stateId === undefined) === (reduced.uncoveredId === undefined)) {
      throw new Error('Supply a reduced-motion capture or name its uncovered state: ' + id)
    }
    if (reduced.stateId !== undefined) {
      matched(reduced.stateId, 'reduced motion').label += ' · Reduced motion'
    } else if (!uncovered.some(row => row.id === reduced.uncoveredId)) {
      throw new Error('Reduced motion must reference an existing uncovered state: ' + id)
    }
    return { id, trigger, frames, reducedMotion: reduced.stateId !== undefined
      ? { stateId: reduced.stateId } : { uncoveredId: reduced.uncoveredId } }
  })
  for (const state of states) state.label = field(state.label, 'rendered state label')
  return { uncovered, motion }
}

function snapshotPlatform(spec) {
  const platform = spec.platform === undefined ? 'ios' : spec.platform
  if (!['ios', 'android', 'web'].includes(platform)) throw new Error('Use ios, android or web as the capture platform')
  return platform
}

function latestMainPage(platform) {
  return { ios: 'iOS', android: 'Android', web: 'Web' }[platform] + ' · Latest main'
}

function verifyMainSource(specFile, spec, platform) {
  if (['ios', 'android', 'web'].some(p => p !== platform && spec.target?.pageName === latestMainPage(p))) {
    throw new Error('The capture platform must match the latest-main page')
  }
  if (spec.source === undefined) {
    if (spec.target?.pageName === latestMainPage(platform)) {
      throw new Error('Supply source.checkout for the latest-main snapshot')
    }
    return null
  }
  const checkout = resolve(dirname(specFile), field(spec.source?.checkout, 'source checkout'))
  const revision = spec.app?.revision
  if (typeof revision !== 'string' || !gitCommit.test(revision)) {
    throw new Error('Use the full Git commit of the captured build')
  }
  function git(...args) {
    try {
      return execFileSync('git', ['-C', checkout, ...args], {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000,
      }).trim()
    } catch {
      throw new Error('Could not verify the source checkout and origin/main')
    }
  }
  if (git('rev-parse', '--verify', 'HEAD') !== revision ||
      git('ls-remote', '--exit-code', 'origin', 'refs/heads/main').split(/\s+/)[0] !== revision) {
    throw new Error('The captured build must match checkout HEAD and the current origin/main commit')
  }
  if (git('status', '--porcelain', '--untracked-files=normal')) {
    throw new Error('Use a clean source checkout for the latest-main capture')
  }
  return { branch: 'main', commit: revision }
}

export function recheckSnapshotSource(specPath, manifestPath) {
  const specFile = realpathSync(specPath)
  const spec = JSON.parse(readFileSync(specFile, 'utf8'))
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const platform = snapshotPlatform(spec)
  const source = verifyMainSource(specFile, spec, platform)
  if (!source || snapshotPlatform(manifest) !== platform || manifest.source?.branch !== source.branch || manifest.source.commit !== source.commit ||
      manifest.app?.revision !== source.commit || manifest.app?.id !== spec.app?.id ||
      manifest.target?.fileId !== spec.target?.fileId ||
      manifest.target?.pageName !== spec.target?.pageName ||
      manifest.target?.pageId !== (spec.target?.pageId ?? null)) {
    throw new Error('Recheck the original spec and manifest for this latest-main snapshot')
  }
  return source
}

export function prepareSnapshot(specPath, outputPath) {
  const specFile = realpathSync(specPath)
  const spec = JSON.parse(readFileSync(specFile, 'utf8'))
  if (spec.version !== 1) throw new Error('Expected snapshot spec version 1')
  const target = {
    fileId: field(spec.target?.fileId, 'Penpot file ID'),
    pageName: field(spec.target?.pageName, 'Penpot page name'),
    pageId: spec.target?.pageId ?? null,
  }
  if (!uuid.test(target.fileId) || (target.pageId !== null &&
      (typeof target.pageId !== 'string' || !uuid.test(target.pageId)))) {
    throw new Error('Use the file ID and optional page ID of the confirmed Penpot destination')
  }
  const app = Object.fromEntries(['id', 'name', 'revision', 'device', 'runtime'].map(name =>
    [name, field(spec.app?.[name], 'app ' + name)]))
  const platform = snapshotPlatform(spec)
  const source = verifyMainSource(specFile, spec, platform)
  const scale = spec.scale ?? 1
  if (platform === 'ios' && ![1, 2, 3].includes(scale)) {
    throw new Error('Use a display scale of 1, 2 or 3')
  }
  if (platform !== 'ios' && (!Number.isFinite(scale) || scale <= 0)) {
    throw new Error('Use a positive ' + (platform === 'android' ? 'Android' : 'web') + ' display scale')
  }
  if (!Array.isArray(spec.states) || !spec.states.length) throw new Error('Supply at least one captured state')
  const captures = spec.states.map(state => readCapture(dirname(specFile), state, scale))
  const states = captures.map(({state}, i) => {
    if (platform === 'web') {
      state.fixture = field(spec.states[i].fixture, 'fixture ID')
      if (!stateId.test(state.fixture)) throw new Error('Use a stable, non-sensitive fixture ID')
      state.landmark = field(spec.states[i].landmark, 'visible landmark')
    }
    return state
  })
  if (new Set(states.map(state => state.id)).size !== states.length) throw new Error('State IDs must be unique')
  if (platform !== 'web' && (spec.coverage !== undefined || spec.states.some(state => state.evidence !== undefined))) {
    throw new Error('Structured coverage is for browser snapshots')
  }
  const coverage = platform === 'web' ? webCoverage(spec, states) : null
  if (spec.target.adopt !== undefined) {
    const { boards, captionId = null } = spec.target.adopt ?? {}
    if (!source || !target.pageId || target.pageName !== latestMainPage(platform)) {
      throw new Error('Adopt a verified latest-main snapshot page by its explicit page ID')
    }
    if (!Array.isArray(boards) || !boards.length || boards.some(entry =>
      !states.some(state => state.id === entry?.stateId) ||
      typeof entry?.boardId !== 'string' || !uuid.test(entry.boardId)) ||
      new Set(boards.map(entry => entry.stateId)).size !== boards.length ||
      new Set(boards.map(entry => entry.boardId)).size !== boards.length ||
      (captionId !== null && (typeof captionId !== 'string' || !uuid.test(captionId)))) {
      throw new Error('Map each existing screenshot board to a unique captured state and supply its source label ID if present')
    }
    target.adopt = { captionId, boards: boards.map(({ stateId, boardId }) => ({ stateId, boardId })) }
  }
  // Keep the original iOS plan shape and run ID so older bundles can resume.
  const snapshot = {
    target, app, ...(platform !== 'ios' ? { platform } : {}), ...(source ? { source } : {}),
    capturedAt: field(spec.capturedAt, 'capture date'), states, ...(coverage ? { coverage } : {}),
  }
  const plan = { ...snapshot, runId: hash(JSON.stringify(snapshot)) }
  const requests = []
  mkdirSync(outputPath)
  try {
    function emit(file, action, input = {}) {
      const code = 'return await (' + executeSnapshot.toString() + ')(' +
        [action, plan, input].map(value => JSON.stringify(value)).join(',') + ',penpot,penpotUtils,storage)\n'
      const ascii = code.replace(/[^\x00-\x7f]/g, character =>
        '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0'))
      writeFileSync(join(outputPath, file), ascii, { mode: 0o600, flag: 'wx' })
      requests.push(file)
    }
    emit('00-preflight.js', 'preflight')
    for (const { state, bytes } of captures) {
      const base64 = bytes.toString('base64')
      const uploadFile = '10-upload-' + state.id + '.js'
      if (base64.length <= uploadChunkSize) {
        emit(uploadFile, 'upload', { id: state.id, base64 })
        continue
      }
      let parts = 0
      for (let start = 0; start < base64.length; start += uploadChunkSize) {
        emit('10-part-' + state.id + '-' + parts + '.js', 'part',
          { id: state.id, index: parts, base64: base64.slice(start, start + uploadChunkSize) })
        parts++
      }
      emit(uploadFile, 'upload', { id: state.id, parts })
    }
    emit('20-open-page.js', 'open')
    for (const { id } of states) emit('30-board-' + id + '.js', 'board', { id })
    emit('40-finish.js', 'finish')
    emit('50-verify.js', 'verify')
    const manifest = { ...plan, requests }
    writeFileSync(join(outputPath, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' })
    return manifest
  } catch (error) {
    rmSync(outputPath, { recursive: true })
    throw error
  }
}

// Stringified into each request and run by the verified remote Penpot session.
export async function executeSnapshot(action, plan, input, penpot, penpotUtils, storage) {
  const { app, runId, target, states, source, coverage, platform = 'ios' } = plan
  const namespace = 'penpot-studio'
  const labels = { ios: 'iOS', android: 'Android', web: 'Web' }
  const label = labels[platform]
  const others = Object.keys(labels).filter(p => p !== platform)
  const latestMainName = label + ' · Latest main'
  const pageKey = platform + '-snapshot'
  const boardKey = platform + '-state'
  const imageKey = platform + '-screenshot'
  const captionKey = platform + '-source'
  if (penpot.currentFile?.id !== target.fileId) throw new Error('The current Penpot file changed')
  const latestMain = source?.branch === 'main' && source.commit === app.revision &&
    /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(source.commit)
  if (others.some(p => target.pageName === labels[p] + ' · Latest main')) {
    throw new Error('The capture platform must match the latest-main page')
  }
  if ((target.pageName === latestMainName || target.adopt) && !latestMain) {
    throw new Error('Publish verified latest-main captures to this snapshot page')
  }
  const runs = storage[platform + 'Snapshots'] ??= {}
  const run = runs[runId] ??= { media: Object.create(null), parts: Object.create(null) }
  const read = (shape, key) => shape?.getSharedPluginData(namespace, key)
  const write = (shape, key, value) => shape.setSharedPluginData(namespace, key, value)
  const metadata = page => JSON.parse(read(page, pageKey) || 'null')

  function findPage() {
    if (target.pageId) return penpotUtils.getPageById(target.pageId)
    const matches = penpotUtils.getPages().filter(page => page.name === target.pageName)
    if (matches.length > 1) throw new Error('Select a page by ID. More than one page has this name')
    return matches.length ? penpotUtils.getPageById(matches[0].id) : null
  }

  function checkDestination(page) {
    if (!page) {
      if (target.pageId) throw new Error('The requested snapshot page was not found')
      return null
    }
    if (others.some(p => read(page, p + '-snapshot'))) {
      throw new Error('The capture platform must match the existing snapshot page')
    }
    const saved = metadata(page)
    if (page.name !== target.pageName || (saved && saved.appId !== app.id) ||
        (!target.pageId && saved?.pending !== runId && saved?.published !== runId) ||
        (!saved && !target.adopt)) {
      throw new Error('Choose an existing Studio snapshot for this app by page ID, or use a new page name')
    }
    const info = saved ?? { appId: app.id }
    if (info.coverage && !coverage) throw new Error('Keep structured evidence on this snapshot page')
    if (info.source?.branch === 'main' && !latestMain) {
      throw new Error('Publish verified latest-main captures to this snapshot page')
    }
    if (info.adopt && JSON.stringify(info.adopt) !== JSON.stringify(target.adopt)) {
      throw new Error('Keep the original board mapping until the first latest-main refresh is published')
    }
    if (target.adopt) {
      if (!target.pageId || target.pageName !== latestMainName ||
          (info.published && info.published !== runId)) {
        throw new Error('Adopt the existing latest-main page once, then refresh by page ID')
      }
      if (!info.published) {
        const children = page.root.children
        const boards = children.filter(shape => shape.type === 'board')
        for (const { boardId } of target.adopt.boards) {
          const board = boards.find(shape => shape.id === boardId)
          const photo = board?.children?.[0]
          if (board?.children?.length !== 1 || photo.type !== 'rectangle' ||
              !photo.fills?.[0]?.fillImage?.id) {
            throw new Error('Adoption requires the original screenshot board and image: ' + boardId)
          }
        }
        const unmapped = boards.some(board => {
          if (target.adopt.boards.some(entry => entry.boardId === board.id)) return false
          const id = read(board, boardKey)
          return !info.pending || !states.some(state => state.id === id) ||
            target.adopt.boards.some(entry => entry.stateId === id)
        })
        if (unmapped || children.some(shape => !['board', 'text'].includes(shape.type))) {
          throw new Error('Map every existing screenshot board on the runtime-only page before refreshing')
        }
        if (target.adopt.captionId && !children.some(shape => shape.id === target.adopt.captionId && shape.type === 'text')) {
          throw new Error('The existing snapshot source label changed')
        }
      }
    }
    if (info.pending && info.pending !== runId) {
      const supersedesPending = latestMain && info.source?.branch === 'main' &&
        info.source.commit !== source.commit && ['preflight', 'open'].includes(action)
      if (!supersedesPending) {
        throw new Error('Resume the pending refresh with its original request files before starting another')
      }
      const touchedStates = page.root.children.filter(shape => shape.type === 'board').map(shape => read(shape, boardKey))
      const missingStates = touchedStates.filter(id => id && !states.some(state => state.id === id))
      if (missingStates.length) throw new Error('Recapture the existing states: ' + missingStates.join(', '))
    }
    const savedStates = info.states ?? []
    const omitted = savedStates.filter(saved => !states.some(state => state.id === saved.id))
    if (omitted.length) throw new Error('Recapture the existing states: ' + omitted.map(state => state.id).join(', '))
    const missing = savedStates.find(saved => !page.root.children.some(shape =>
      shape.type === 'board' && shape.id === saved.boardId && read(shape, boardKey) === saved.id))
    if (missing) throw new Error('Restore the original board on the snapshot page before refreshing: ' + missing.id)
    return info
  }

  if (action === 'preflight') {
    const page = findPage()
    const info = checkDestination(page)
    return { fileId: target.fileId, pageId: page?.id ?? null, appId: app.id,
      published: info?.published === runId, states: states.map(state => state.id) }
  }

  if (action === 'part' || action === 'upload') {
    const state = states.find(state => state.id === input.id)
    if (!state) throw new Error('Unknown state in upload request')
    if (action === 'part') {
      if (!run.media[state.id]) (run.parts[state.id] ??= [])[input.index] = input.base64
      return { state: state.id, part: input.index }
    }
    if (!run.media[state.id]) {
      const parts = run.parts[state.id] ?? []
      if (input.parts && Object.keys(parts).length !== input.parts) {
        throw new Error('Send every part before uploading ' + state.id)
      }
      const bytes = Uint8Array.from(atob(input.base64 ?? parts.join('')), letter => letter.charCodeAt(0))
      const media = await penpot.uploadMediaData(state.id + '.png', bytes, 'image/png')
      if (!media?.id || media.width !== state.width || media.height !== state.height) {
        throw new Error('Unexpected uploaded PNG for ' + state.id)
      }
      run.media[state.id] = media
      delete run.parts[state.id]
    }
    return { staged: state.id, mediaId: run.media[state.id].id }
  }

  if (action === 'open') {
    let page = findPage()
    const info = checkDestination(page)
    if (info?.published !== runId && states.some(state => !run.media[state.id])) {
      throw new Error('Upload all verified captures before opening the snapshot page')
    }
    if (!page) {
      page = penpot.createPage()
      page.name = target.pageName
      write(page, pageKey, JSON.stringify({ appId: app.id, pending: runId, ...(source ? { source } : {}) }))
    }
    if (penpot.currentPage?.id !== page.id) await penpot.openPage(page)
    run.pageId = page.id
    if (info?.published === runId) return { pageId: page.id, published: true }
    write(page, pageKey, JSON.stringify({
      ...info, appId: app.id, pending: runId,
      ...(source ? { source } : {}),
      ...(target.adopt ? { adopt: target.adopt } : {}),
    }))
    return { pageId: page.id, published: false }
  }

  const page = penpot.currentPage
  const expectedPageId = target.pageId ?? run.pageId
  if (!expectedPageId || page?.id !== expectedPageId) throw new Error('The current Penpot page changed')
  const info = checkDestination(page)
  if (info.pending !== runId && info.published !== runId) throw new Error('Open the snapshot page with this run first')
  const children = () => page.root.children
  const near = (a, b) => Number.isFinite(a) && Math.abs(a - b) < 0.01
  const sourceLabel = (latestMain
    ? 'main · ' + app.revision.slice(0, 12) + ' · ' + plan.capturedAt + '\n' + app.device + ' · ' + app.runtime
    : app.name + ' · ' + label + '\n' + app.revision + ' · ' + app.device + ' · ' + app.runtime + '\nCaptured ' + plan.capturedAt) +
    (coverage ? '\nCoverage · ' + states.filter(state => state.evidence.kind === 'observed').length +
      ' observed · ' + states.filter(state => state.evidence.kind === 'replayed').length +
      ' replayed · ' + coverage.uncovered.length + ' uncovered' : '')

  function tagged(shapes, key, value) {
    const matches = shapes.filter(shape => read(shape, key) === value)
    if (matches.length > 1) throw new Error('Duplicate snapshot layer for ' + value)
    return matches[0]
  }

  function receipt(state, expectedImage) {
    const board = tagged(children(), boardKey, state.id)
    const photo = tagged(board?.children ?? [], imageKey, state.id)
    const image = photo?.fills?.[0]?.fillImage
    const width = state.width / state.scale
    const height = state.height / state.scale
    if (board?.type !== 'board' || board.name !== state.label || !image ||
        image.id !== expectedImage || image.width !== state.width || image.height !== state.height ||
        !near(board.width, width) || !near(board.height, height) ||
        !near(photo.parentX, 0) || !near(photo.parentY, 0) ||
        !near(photo.width, width) || !near(photo.height, height)) {
      throw new Error('Penpot read-back did not match ' + state.id)
    }
    return { id: state.id, boardId: board.id, imageId: image.id, sha256: state.sha256,
      ...(platform === 'web' ? { fixture: state.fixture, landmark: state.landmark,
        ...(state.evidence ? { evidence: state.evidence } : {}) } : {}) }
  }

  function setCaption(text) {
    let caption = tagged(children(), captionKey, app.id)
    if (!caption && target.adopt?.captionId) {
      caption = children().find(shape => shape.id === target.adopt.captionId)
      write(caption, captionKey, app.id)
    }
    if (!caption) {
      caption = penpot.createText(text)
      caption.name = label + ' snapshot source'
      caption.x = 48
      caption.y = 32
      caption.growType = 'auto-width'
      write(caption, captionKey, app.id)
    } else {
      caption.characters = text
    }
  }

  if (action === 'board' && info.published !== runId) {
    const state = states.find(state => state.id === input.id)
    const media = state && run.media[state.id]
    if (!media) throw new Error('Stage the screenshot before updating its board')
    const adoptedBoardId = target.adopt?.boards.find(entry => entry.stateId === state.id)?.boardId
    let board = adoptedBoardId ? children().find(shape => shape.id === adoptedBoardId) :
      tagged(children(), boardKey, state.id)
    const width = state.width / state.scale
    const height = state.height / state.scale
    const undo = penpot.history.undoBlockBegin()
    try {
      if (!run.wroteBoard) {
        setCaption(app.name + ' · ' + label + '\nUpdating snapshot for ' + app.revision)
        run.wroteBoard = true
      }
      if (!board) {
        if (!run.grid) {
          const bottom = Math.max(84, ...children().filter(shape => shape.type === 'board')
            .map(shape => shape.y + shape.height))
          run.grid = { top: bottom + 72, next: 0 }
        }
        const columnWidth = Math.max(...states.map(state => state.width / state.scale)) + 48
        const rowHeight = Math.max(...states.map(state => state.height / state.scale)) + 72
        const index = run.grid.next++
        board = penpot.createBoard()
        board.resize(width, height)
        board.x = 48 + index % 4 * columnWidth
        board.y = run.grid.top + Math.floor(index / 4) * rowHeight
        board.clipContent = true
        write(board, boardKey, state.id)
      } else if (!near(board.width, width) || !near(board.height, height)) {
        board.resize(width, height)
      }
      board.name = state.label
      if (adoptedBoardId) write(board, boardKey, state.id)
      let photo = adoptedBoardId ? board.children[0] : tagged(board.children, imageKey, state.id)
      if (!photo) {
        photo = penpot.createRectangle()
        photo.name = { ios: 'Simulator screenshot', android: 'Emulator screenshot', web: 'Browser screenshot' }[platform]
        board.appendChild(photo)
        write(photo, imageKey, state.id)
      }
      if (adoptedBoardId) write(photo, imageKey, state.id)
      photo.resize(width, height)
      photo.fills = [{ fillOpacity: 1, fillImage: media }]
      penpotUtils.setParentXY(photo, 0, 0)
      return { state: state.id, boardId: board.id }
    } finally {
      penpot.history.undoBlockFinish(undo)
    }
  }

  if (action === 'finish' && info.published !== runId) {
    const verified = states.map(state => receipt(state, run.media[state.id]?.id))
    setCaption(sourceLabel)
    write(page, pageKey, JSON.stringify({ appId: app.id, published: runId, app, ...(source ? { source } : {}), capturedAt: plan.capturedAt,
      states: verified, ...(coverage ? { coverage } : {}) }))
    return { pageId: page.id, states: verified.length, revision: app.revision }
  }

  if (!['board', 'finish', 'verify'].includes(action)) throw new Error('Unknown snapshot request')
  if (info.published !== runId) throw new Error('Finish the snapshot before checking delivery')
  if (tagged(children(), captionKey, app.id)?.characters !== sourceLabel) {
    throw new Error('Published snapshot source label did not pass read-back')
  }
  if (JSON.stringify(info.coverage) !== JSON.stringify(coverage)) {
    throw new Error('Published snapshot coverage did not pass read-back')
  }
  const verified = states.map(state => {
    const saved = info.states?.find(saved => saved.id === state.id)
    const result = receipt(state, saved?.imageId)
    if (saved?.sha256 !== state.sha256 || saved.boardId !== result.boardId ||
        (platform === 'web' && (saved.fixture !== state.fixture || saved.landmark !== state.landmark ||
          JSON.stringify(saved.evidence) !== JSON.stringify(state.evidence)))) {
      throw new Error('Published snapshot did not match ' + state.id)
    }
    return result
  })
  return { url: penpot.location.href, pageId: page.id, app, states: verified, ...(coverage ? { coverage } : {}) }
}

export function runSnapshotCli(args, entry) {
  try {
    if (args[0] === '--check-source' && args.length === 3) {
      console.log(JSON.stringify(recheckSnapshotSource(args[1], args[2])))
    } else {
      if (args.length !== 2 || args[0] === '--check-source') {
        throw new Error('Usage: node ' + entry + ' <spec.json> <new-request-directory> | --check-source <spec.json> <manifest.json>')
      }
      const manifest = prepareSnapshot(args[0], args[1])
      console.log(JSON.stringify({ runId: manifest.runId, requests: manifest.requests }, null, 2))
    }
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}

export function isSnapshotCli(moduleUrl) {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(moduleUrl))
  } catch {
    return false
  }
}

if (isSnapshotCli(import.meta.url)) {
  runSnapshotCli(process.argv.slice(2), 'app-snapshot.mjs')
}
