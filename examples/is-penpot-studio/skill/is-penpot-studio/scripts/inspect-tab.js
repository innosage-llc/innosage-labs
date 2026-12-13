// Read-only body for Penpot MCP execute_code. Return only this tab's context.
const management = typeof penpotMgmt === 'undefined' ? null : penpotMgmt
const workspace = management?.workspace
const params = penpot.location?.params ?? {}
const teamId = params['team-id'] ?? workspace?.teamId
const projectId = params['project-id']

if (workspace?.status === 'loading') return { kind: 'loading' }

const file = penpot.currentFile
if (file) {
  const page = penpot.currentPage
  const design = {
    kind: 'file', teamId, fileId: file.id, file: file.name,
    pageId: page?.id, page: page?.name, readable: false,
  }
  if (page) {
    try {
      design.readable = Boolean(penpotUtils.shapeStructure(page.root, 1))
    } catch {
      // The file is open but page access still needs verification.
    }
  }
  return design
}

if (params.screen !== 'dashboard-recent' && params.screen !== 'dashboard-files') {
  return { kind: 'unknown' }
}

const kind = params.screen === 'dashboard-files' ? 'project' : 'team'
const tab = { kind, teamId, projectId, readable: false }
if (!management || !teamId || (kind === 'project' && !projectId)) return tab

async function inspectDashboard() {
  try {
    const teams = await management.listTeams()
    tab.team = teams.find(team => team.id === teamId)?.name
  } catch {
    // Reading project metadata can work without permission to list teams.
  }
  try {
    const projects = await management.listProjects({ teamId })
    if (kind === 'team') {
      tab.readable = true
    } else {
      const project = projects.find(item => item.id === projectId)
      if (project) {
        tab.project = project.name
        tab.fileCount = (await project.listFiles()).length
        tab.readable = true
      }
    }
  } catch {
    // Keep the confirmed identity even if this tab can't list its contents.
  }
  // A session survives navigation, including while these reads are in flight.
  const current = penpot.location.params
  if (current.screen !== params.screen || current['team-id'] !== params['team-id'] ||
      current['project-id'] !== projectId) {
    return { kind: 'loading' }
  }
  return tab
}

return inspectDashboard()
