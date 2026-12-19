// Prepend this function to the same Penpot MCP execute_code call as a design write.
function assertDesignPage(fileId, pageId, snapshotPageId) {
  const file = penpot.currentFile
  const page = penpot.currentPage
  if (!fileId || !pageId || file?.id !== fileId || page?.id !== pageId) {
    throw new Error('The Penpot design destination changed')
  }
  const runtimePlatforms = ['ios', 'android', 'web']
  if (page.id === snapshotPageId ||
      ['iOS · Latest main', 'Android · Latest main', 'Web · Latest main'].includes(page.name) ||
      runtimePlatforms.some(platform => page.getSharedPluginData('penpot-studio', platform + '-snapshot')) ||
      file.pages.some(candidate => candidate.name === '00 · Start here' && runtimePlatforms.some(platform =>
        candidate.getSharedPluginData('penpot-studio', platform + '-runtime-page') === page.id))) {
    throw new Error('Select the matching feature design page for the proposal')
  }
  return page
}
