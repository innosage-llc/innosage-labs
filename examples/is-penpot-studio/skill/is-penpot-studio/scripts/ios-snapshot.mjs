// Keep the original entry point for existing iOS capture commands and imports.
import { isSnapshotCli, runSnapshotCli } from './app-snapshot.mjs'

export { executeSnapshot, prepareSnapshot, recheckSnapshotSource } from './app-snapshot.mjs'

if (isSnapshotCli(import.meta.url)) {
  runSnapshotCli(process.argv.slice(2), 'ios-snapshot.mjs')
}
