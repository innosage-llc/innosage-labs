import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// Evaluate the exact function body passed to execute_code with synthetic Penpot globals.
const probe = new URL('./skill/is-penpot-studio/scripts/inspect-tab.js', import.meta.url)
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
const inspect = new AsyncFunction('penpot', 'penpotMgmt', 'penpotUtils', readFileSync(probe, 'utf8'))

function dashboard(projectId) {
  const params = {
    screen: projectId ? 'dashboard-files' : 'dashboard-recent',
    'team-id': 'team', 'project-id': projectId,
  }
  return { location: { params }, currentFile: null, currentPage: null }
}

test('team and project tabs with no workspace resolve independently by ID', async () => {
  const reads = []
  const management = {
    workspace: { status: 'none' },
    listTeams: async () => [{ id: 'team', name: 'Studio' }],
    listProjects: async ({ teamId }) => [
      { id: 'other', name: 'Recorder' },
      {
        id: 'project', name: 'Recorder',
        async listFiles() {
          reads.push(teamId)
          return [{ name: 'Private file' }]
        },
      },
    ],
  }
  const team = await inspect(dashboard(), management)
  const project = await inspect(dashboard('project'), management)
  assert.equal(team.kind, 'team')
  assert.equal(team.team, 'Studio')
  assert.equal(team.readable, true)
  assert.deepEqual(project, {
    kind: 'project', teamId: 'team', team: 'Studio', projectId: 'project',
    project: 'Recorder', readable: true, fileCount: 1,
  })
  assert.deepEqual(reads, ['team'])
})

test('distinguishes an empty project, unavailable files and a stale project link', async () => {
  const denied = async () => { throw new Error('Access denied') }
  const management = {
    listTeams: denied,
    listProjects: async () => [
      { id: 'empty', name: 'New', listFiles: async () => [] },
      { id: 'restricted', name: 'Other', listFiles: denied },
    ],
  }
  const empty = await inspect(dashboard('empty'), management)
  assert.equal(empty.readable, true)
  assert.equal(empty.fileCount, 0)
  const restricted = await inspect(dashboard('restricted'), management)
  assert.equal(restricted.readable, false)
  assert.equal(restricted.project, 'Other')
  assert.equal(restricted.fileCount, undefined)
  assert.equal((await inspect(dashboard('missing'), management)).readable, false)
  const unscoped = dashboard()
  unscoped.location.params.screen = 'dashboard-files'
  assert.equal((await inspect(unscoped, management)).readable, false)
  assert.equal((await inspect(dashboard(), null)).readable, false)
})

test('a file needs a readable page structure and each probe sees the current page', async () => {
  const file = { id: 'file', name: 'Recorder' }
  const tab = { currentFile: file, currentPage: null }
  assert.equal((await inspect(tab)).readable, false)
  tab.currentPage = { id: 'one', name: 'Saved', root: {} }
  const failed = await inspect(tab, null, { shapeStructure() { throw new Error('Suspended') } })
  assert.equal(failed.readable, false)
  assert.equal(failed.pageId, 'one')
  tab.currentPage = { id: 'two', name: 'Saved', root: {} }
  const calls = []
  const current = await inspect(tab, null, {
    shapeStructure(root, depth) {
      calls.push({ root, depth })
      return { children: [] }
    },
  })
  assert.equal(current.readable, true)
  assert.equal(current.fileId, 'file')
  assert.equal(current.pageId, 'two')
  assert.deepEqual(calls, [{ root: tab.currentPage.root, depth: 1 }])
})

test('a loading workspace or unknown screen does not count as a team dashboard', async () => {
  const tab = { currentFile: { id: 'old' } }
  assert.equal((await inspect(tab, { workspace: { status: 'loading' } })).kind, 'loading')
  assert.equal((await inspect({ currentFile: null }, null)).kind, 'unknown')
})

test('navigation during a dashboard read discards the previous context', async () => {
  const tab = dashboard()
  const result = await inspect(tab, {
    listTeams: async () => [],
    async listProjects() {
      tab.location = dashboard('new-project').location
      return []
    },
  })
  assert.equal(result.kind, 'loading')
})
