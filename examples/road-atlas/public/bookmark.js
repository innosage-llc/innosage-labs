// A private pointer to an elapsed moment. Never trust a stored frame, label,
// place, or consent flag. The editor samples fresh pixels from the user's clips.
const features = new Set(['crosswalk', 'lane', 'sign', 'surface'])
export function readBookmark(input, fingerprint, duration) {
  const fail = () => {
    throw new Error('Choose a Road Atlas bookmark for this recording.')
  }
  if (typeof input !== 'string' || input.length > 1024) fail()
  let value
  try {
    value = JSON.parse(input)
  } catch {
    fail()
  }
  if (
    !value ||
    typeof value !== 'object' ||
    Object.keys(value).sort().join() !== 'feature,fingerprint,moment,schema' ||
    value.schema !== 'road-atlas/bookmark/1' ||
    !/^[0-9a-f]{64}$/.test(fingerprint) ||
    value.fingerprint !== fingerprint ||
    !Number.isFinite(duration) ||
    !Number.isFinite(value.moment) ||
    value.moment < 0 ||
    value.moment > duration ||
    Math.abs(value.moment * 10 - Math.round(value.moment * 10)) > 1e-7 ||
    !features.has(value.feature)
  )
    fail()
  return { moment: value.moment, feature: value.feature }
}
