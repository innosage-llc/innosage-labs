const encoder = new TextEncoder()
const assert = (condition, message) => {
  if (!condition) throw new Error(message)
}

async function digest(bytes) {
  assert(globalThis.crypto?.subtle, 'Drive matching requires HTTPS or localhost.')
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

// The sampled digest is a duplicate hint, not authentication or proof of origin.
// File names, selection order, filesystem dates and annotation edits play no role.
export async function driveFingerprint(files) {
  assert(files.length >= 1 && files.length <= 4, 'Choose one to four clips.')
  const ids = await Promise.all(
    Array.from(files, async (file) => {
      assert(Number.isSafeInteger(file.size) && file.size > 0, 'Choose a nonempty video file.')
      const stride = 65536,
        samples = 5
      const parts = [encoder.encode('road-atlas/clip/v1/' + file.size + '/')]
      if (file.size <= stride * samples) parts.push(file)
      else
        for (let i = 0; i < samples; i++) {
          const offset = Math.floor(((file.size - stride) * i) / (samples - 1))
          parts.push(file.slice(offset, offset + stride))
        }
      return digest(await new Blob(parts).arrayBuffer())
    }),
  )
  assert(new Set(ids).size === ids.length, 'The same clip was selected twice. Choose each view once.')
  return digest(encoder.encode('road-atlas/drive/v1/' + ids.sort().join('/')))
}
