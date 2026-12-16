// Keep the original entry point for existing iOS capture commands and imports.
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runSnapshotCli } from './app-snapshot.mjs'

export { executeSnapshot, prepareSnapshot, recheckSnapshotSource } from './app-snapshot.mjs'

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runSnapshotCli(process.argv.slice(2), 'ios-snapshot.mjs')
}
