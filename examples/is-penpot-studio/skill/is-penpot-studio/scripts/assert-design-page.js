// Prepend this function to the same Penpot MCP execute_code call as a design write.
function assertDesignPage(fileId, pageId, snapshotPageId) {
  const file = penpot.currentFile
  const page = penpot.currentPage
  if (!fileId || !pageId || file?.id !== fileId || page?.id !== pageId) {
    throw new Error('The Penpot design destination changed')
  }
  if (page.id === snapshotPageId || page.name === 'iOS · Latest main' ||
      page.getSharedPluginData('penpot-studio', 'ios-snapshot') || file.pages.some(candidate =>
        candidate.name === '00 · Start here' &&
        candidate.getSharedPluginData('penpot-studio', 'ios-runtime-page') === page.id)) {
    throw new Error('Select the matching feature design page for the proposal')
  }
  return page
}
