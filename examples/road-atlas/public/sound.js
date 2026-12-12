// “Passing Windows” · eight measures in D major, with a B minor night variation.
// Each line holds bass, four bowed voices, and an eight-step electric-key phrase.
// An empty step lets the previous note ring into the next chord.
const score = [
  [38, [57, 61, 64, 66], [76, 73, 0, 69, 0, 71, 0, 0]],
  [37, [57, 59, 64, 69], [0, 0, 69, 0, 64, 0, 0, 66]],
  [35, [54, 57, 62, 64], [69, 0, 71, 0, 0, 74, 0, 0]],
  [31, [55, 59, 62, 66], [0, 71, 0, 69, 0, 0, 66, 0]],
  [40, [55, 59, 62, 66], [76, 74, 0, 71, 0, 69, 0, 0]],
  [42, [57, 61, 64, 69], [0, 0, 68, 0, 69, 0, 0, 73]],
  [43, [55, 59, 62, 69], [74, 0, 0, 71, 0, 69, 0, 0]],
  [33, [57, 59, 62, 64], [0, 0, 64, 0, 0, 0, 0, 0]],
]
const frequency = (note) => 440 * 2 ** ((note - 69) / 12)
const random = () => Math.random() * 2 - 1

function gain(ctx, destination, level = 1) {
  const g = ctx.createGain()
  g.gain.value = level
  g.connect(destination)
  return g
}

function filter(ctx, destination, type, hz, q = 0.55) {
  const f = ctx.createBiquadFilter()
  f.type = type
  f.frequency.value = hz
  f.Q.value = q
  f.connect(destination)
  return f
}

// No media inputs. Two independent channels of noise provide both a diffuse
// room impulse and the road texture. The rain layer has sparse, short impacts.
function texture(ctx, seconds, kind) {
  const length = Math.floor(ctx.sampleRate * seconds)
  const b = ctx.createBuffer(2, length, ctx.sampleRate)
  for (let side = 0; side < 2; side++) {
    const samples = b.getChannelData(side)
    let impact = 0
    for (let i = 0; i < length; i++) {
      if (kind === 'hall') {
        const t = i / ctx.sampleRate - 0.028
        samples[i] = t > 0 ? random() * Math.min(1, t * 48) * Math.exp(-t * 2.3) : 0
      } else if (kind === 'rain') {
        if (Math.random() * ctx.sampleRate < 54) impact = Math.random() * 0.8
        samples[i] = random() * (0.13 + impact)
        impact *= 0.996
      } else samples[i] = random()
    }
  }
  return b
}

function orchestra(ctx) {
  const output = gain(ctx, ctx.destination, 0)
  const mix = filter(ctx, output, 'highpass', 35)
  const music = filter(ctx, mix, 'lowpass', 2200)
  const hall = ctx.createConvolver()
  hall.buffer = texture(ctx, 3.1, 'hall')
  music.connect(hall)
  hall.connect(filter(ctx, gain(ctx, mix, 0.62), 'lowpass', 3700))

  const road = texture(ctx, 4.73, 'road')
  function loop(buffer, destination) {
    const src = ctx.createBufferSource()
    src.buffer = buffer
    src.loop = true
    src.connect(destination)
    src.start()
  }
  const rain = gain(ctx, mix, 0)
  loop(texture(ctx, 5.37, 'rain'), filter(ctx, filter(ctx, rain, 'highpass', 620), 'lowpass', 4400))
  const wheels = gain(ctx, mix, 0)
  loop(road, filter(ctx, wheels, 'bandpass', 145, 0.85))

  function wave(amplitudes) {
    return ctx.createPeriodicWave(new Float32Array(amplitudes.length), new Float32Array(amplitudes))
  }
  const bow = wave([0, 1, 0.41, 0.29, 0.13, 0.1, 0.065, 0.046, 0.03, 0.019])
  const felt = wave([0, 1, 0.18, 0.084, 0.009, 0.031])
  function voice(source, destination, at, pan, peak, attack, hold, release) {
    const spread = ctx.createStereoPanner()
    spread.pan.value = pan
    spread.connect(destination)
    const envelope = gain(ctx, spread, 0)
    const end = at + attack + hold + release
    envelope.gain.setValueAtTime(0, at)
    envelope.gain.linearRampToValueAtTime(peak, at + attack)
    envelope.gain.setValueAtTime(peak, at + attack + hold)
    envelope.gain.exponentialRampToValueAtTime(peak * 0.001, end)
    envelope.gain.linearRampToValueAtTime(0, end + 0.025)
    source.connect(envelope)
    source.start(at)
    source.stop(end + 0.03)
    return spread.pan
  }
  function tone(note, shape, cents = 0) {
    const o = ctx.createOscillator()
    if (shape) o.setPeriodicWave(shape)
    o.frequency.value = frequency(note)
    o.detune.value = cents
    return o
  }
  function key(note, at, velocity, pan) {
    voice(tone(note, felt), music, at, pan, velocity, 0.023, 0.036, 4.4)
    // A soft, slightly inharmonic tine under the fundamental.
    voice(tone(note + 12, null, 8), music, at, -pan * 0.7, velocity * 0.17, 0.014, 0, 1.45)
  }
  function chord(root, notes, at, length, level) {
    voice(tone(root, felt), music, at, 0, level * 1.85, 0.49, length - 0.8, 2.2)
    notes.forEach((note, i) => {
      for (const side of [-1, 1]) {
        const detune = side * (3.4 + i * 0.74) + random()
        voice(
          tone(note, bow, detune),
          music,
          at + i * 0.041,
          side * (0.32 + i * 0.15),
          level * 0.44,
          0.92 + i * 0.11,
          length - 1.45,
          3.7,
        )
      }
    })
  }
  function passing(at, direction, wet) {
    const src = ctx.createBufferSource()
    src.buffer = road
    src.playbackRate.setValueAtTime(1.08, at)
    src.playbackRate.linearRampToValueAtTime(0.84, at + 2.9)
    const air = filter(ctx, mix, 'bandpass', wet ? 830 : 445, 0.85)
    const pan = voice(src, air, at, -direction * 0.93, wet ? 0.105 : 0.085, 1.35, 0.09, 2.9)
    pan.setValueAtTime(-direction * 0.93, at)
    pan.linearRampToValueAtTime(direction * 0.93, at + 2.85)
  }

  let step = 0,
    next = ctx.currentTime + 0.045,
    row = 0,
    beat = 0.55
  let night,
    wet,
    dusk,
    brightness,
    profile,
    phase,
    last,
    pickup = false
  function visit(v) {
    const bars = v?.profile || []
    const signature = [v?.id, v?.weather, v?.light, ...bars].join('/')
    if (last === signature) return
    pickup = step > 0
    last = signature
    night = v?.light === 'night'
    dusk = v?.light === 'dusk'
    wet = v?.weather === 'rain'
    const still = v?.weather === 'snow' || v?.weather === 'fog'
    profile = Array.from(
      { length: 32 },
      (_, i) => Math.min(15, Math.max(0, Number(bars[i] ?? 7) || 0)) / 15,
    )
    brightness = profile.reduce((a, b) => a + b, 0) / 32
    phase = Array.from(String(v?.id || '')).reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 32, 0)
    const t = ctx.currentTime
    rain.gain.setTargetAtTime(wet ? 0.31 : 0, t, 0.49)
    wheels.gain.setTargetAtTime(still ? 0.064 : night ? 0.105 : 0.16, t, 0.72)
    music.frequency.setTargetAtTime(
      (night ? 1020 : dusk ? 1800 : 2480) * (still ? 0.72 : 1) + 970 * brightness,
      t,
      0.51,
    )
  }

  // Schedule by audio time. A late browser event never fires a backlog of notes.
  function tick() {
    const now = ctx.currentTime
    if (next < now) next = now + 0.035
    while (next < now + 0.28) {
      const bar = Math.floor(step / 8)
      const i = step % 8
      // Keep the current melody and harmony paired until the next downbeat.
      if (i === 0) row = (bar + (night ? 2 : 0)) % score.length
      const [bass, strings, phrase] = score[row]
      const light = profile[(step + phase) % 32]
      const pan = (light - 0.5) * 0.65 + 0.17 * Math.sin(step * 0.97)
      if (i === 0) {
        beat = (night ? 0.61 : dusk ? 0.56 : 0.51) + (0.5 - brightness) * 0.06
        chord(bass, strings, next, beat * 8, 0.049 + 0.009 * brightness)
      }
      if (i === 3 && bar % 2 === 0) passing(next, bar % 4 === 0 ? 1 : -1, wet)
      // The opening call returns over each new view. Dimmer bars soften the
      // answer, while points of light in later phrases add high harmonics.
      const note = phrase[i]
      if (pickup || (step === 0 && night)) {
        key(76, next, 0.112, pan)
        key(71, next + beat * 0.58, 0.063, -pan)
        pickup = false
      } else if (note) {
        key(note, next, 0.084 + light * 0.055, pan)
      } else if (light > 0.69 && i === 5 && bar > 0) {
        key(strings[1] + 12, next, 0.045, -pan)
      }
      next += beat
      step++
    }
  }
  return { visit, tick, volume: output.gain }
}

export function createSound() {
  let ctx,
    player,
    interval,
    suspension,
    stopped = false,
    paused = false,
    current
  function setVisit(v) {
    if (stopped) return
    current = v
    player?.visit(v)
  }
  function pause(value, starting = false) {
    paused = !!value
    if (!player || stopped) return
    clearTimeout(suspension)
    const audio = ctx
    player.volume.setTargetAtTime(paused ? 0 : 0.88, audio.currentTime, paused ? 0.045 : 0.115)
    if (paused) {
      suspension = setTimeout(() => {
        if (paused && !stopped) void audio.suspend().catch(() => {})
      }, 320)
    } else {
      if (!starting) void audio.resume().catch(() => {})
      player.tick()
    }
  }
  async function enable(v = current) {
    if (stopped) return
    try {
      if (!ctx) {
        const Audio = globalThis.AudioContext || globalThis.webkitAudioContext
        if (!Audio) throw new Error('Sound is unavailable in this browser.')
        ctx = new Audio()
        player = orchestra(ctx)
        interval = setInterval(() => {
          if (!paused) player.tick()
        }, 100)
      }
      setVisit(v)
      const ready = ctx.resume()
      pause(paused, true)
      await ready
    } catch (error) {
      destroy()
      throw error
    }
  }
  function destroy() {
    if (stopped) return
    stopped = true
    clearTimeout(suspension)
    clearInterval(interval)
    if (!ctx) return
    const audio = ctx
    player?.volume.setTargetAtTime(0, audio.currentTime, 0.018)
    player = ctx = current = null
    const close = () => void audio.close().catch(() => {})
    if (audio.state === 'running') setTimeout(close, 145)
    else close()
  }
  return { enable, setVisit, pause, destroy }
}
