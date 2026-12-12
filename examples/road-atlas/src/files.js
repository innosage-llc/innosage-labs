// Explicit allowlist. The repository, tests, database and operator notes never ship.
export const assets = new Map(
  [
    'index.html',
    'app.js',
    'atlas.css',
    'globe.js',
    'land.json',
    'street.js',
    'street.css',
    'routes.css',
    'routes.js',
    'route-chart.js',
    'route-gps.js',
    'gps-hints.js',
    'street-renderer.js',
    'district.js',
    'sound.js',
    'transit.js',
    'journey.js',
    'journey-data.js',
    'journey-renderer.js',
    'journey-track.js',
    'journey.css',
    'replay.js',
    'surround.js',
    'replay.css',
    'editor.js',
    'bookmark.js',
    'identity.js',
    'editor.css',
    'panorama.js',
    'locate.js',
    'visits.js',
    'icon.svg',
  ].map((name) => {
    const mime = {
      html: 'text/html',
      js: 'text/javascript',
      css: 'text/css',
      json: 'application/json',
      svg: 'image/svg+xml',
    }
    return [
      name === 'index.html' ? '/' : '/' + name,
      {
        type: mime[name.split('.').at(-1)] + '; charset=utf-8',
        url: new URL('../public/' + name, import.meta.url),
      },
    ]
  }),
)
assets.set('/scene-view.js', {
  type: 'text/javascript; charset=utf-8',
  url: new URL('./scene-view.js', import.meta.url),
})
assets.set('/scene.js', {
  type: 'text/javascript; charset=utf-8',
  url: new URL('./scene.js', import.meta.url),
})
