// Make the two dependency-free utilities available to an extracted file://
// page without a module loader, bundler, inline script or network request.
import { readFileSync } from 'node:fs'
export function localMedia() {
  const sources = ['identity', 'panorama'].map((name) => {
    const text = readFileSync(new URL('../public/' + name + '.js', import.meta.url), 'utf8')
    if (/^import /m.test(text)) throw Error('Expected a standalone media utility.')
    return text.replace(/^export /gm, '')
  })
  return (
    ";(() => {\n'use strict'\n" +
    sources.join('\n') +
    '\nwindow.RoadMedia = { driveFingerprint, offerPanorama }\n})()\n'
  )
}
