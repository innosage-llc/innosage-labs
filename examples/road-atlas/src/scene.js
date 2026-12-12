// Shared validator for the Worker, local server and preview. Only an occupancy
// grid crosses the network. Nothing in this format proves capture or anonymity.
export function cells(bits) {
  const invalid = () => {
    throw new Error('Choose an unmodified coarse scene from the local model tool.')
  }
  if (typeof bits !== 'string' || bits.length !== 5464 || !/^[A-Za-z0-9+/]{5462}==$/.test(bits)) invalid()
  const bytes = atob(bits)
  if (btoa(bytes) !== bits || /[ -~]{14}/.test(bytes)) invalid()
  const xyz = []
  for (let i = 0; i < 32768; i++) {
    if (bytes.charCodeAt(i >> 3) & (1 << (i & 7))) xyz.push([i & 31, (i >> 5) & 31, i >> 10])
  }
  if (xyz.length < 100 || xyz.length > 7000) invalid()
  return xyz
}

export function readShape(text, drive, visit) {
  const fail = () => {
    throw new Error('Choose Scene.atlas-shape.json from the same original drive and moment.')
  }
  if (typeof text !== 'string' || text.length > 6144) fail()
  let file
  try {
    file = JSON.parse(text)
  } catch {
    fail()
  }
  if (
    !file ||
    file.schema !== 'road-atlas/shape/1' ||
    Object.keys(file).sort().join() !== 'bits,end,fingerprint,schema,start' ||
    typeof file.fingerprint !== 'string' ||
    !/^[0-9a-f]{64}$/.test(file.fingerprint) ||
    file.fingerprint !== drive.fingerprint ||
    !Number.isFinite(file.start) ||
    !Number.isFinite(file.end) ||
    file.start < 0 ||
    file.end > drive.duration ||
    file.end - file.start > 10 ||
    file.end - file.start < 8 ||
    !(file.start <= visit.moment && visit.moment <= file.end) ||
    (text.match(/:/g) || []).length !== 5
  )
    fail()
  cells(file.bits)
  return file.bits
}
