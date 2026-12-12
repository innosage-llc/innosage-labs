// Original two-voice pad, glass notes and a filtered noise floor. No samples or network.
export function soundscape() {
  let audio,
    bus,
    air,
    beat = -1,
    voices = [];
  function gain(parent, n) {
    const out = audio.createGain();
    out.gain.value = n;
    out.connect(parent);
    return out;
  }
  function note(freq, amp, delay) {
    const osc = audio.createOscillator(),
      v = gain(bus, 0);
    osc.type = 'sine';
    osc.frequency.value = freq;
    const now = audio.currentTime + delay;
    v.gain.setValueAtTime(0.0001, now);
    v.gain.exponentialRampToValueAtTime(amp, now + 0.07);
    v.gain.exponentialRampToValueAtTime(0.0001, now + 3.8);
    osc.connect(v);
    osc.start(now);
    osc.stop(now + 4);
    osc.onended = () => v.disconnect();
  }
  function enable() {
    if (audio) {
      audio.resume();
      return;
    }
    audio = new AudioContext();
    bus = gain(audio.destination, 0);
    const buffer = audio.createBuffer(1, audio.sampleRate * 3, audio.sampleRate);
    const ch = buffer.getChannelData(0);
    let seed = 3492;
    for (let i = 0; i < ch.length; i++) {
      seed = (seed * 16807) % 2147483647;
      ch[i] = seed / 1073741824 - 1;
    }
    const breeze = audio.createBufferSource();
    breeze.buffer = buffer;
    breeze.loop = true;
    air = audio.createBiquadFilter();
    air.frequency.value = 320;
    air.Q.value = 0.5;
    breeze.connect(air);
    air.connect(gain(bus, 0.17));
    breeze.start();
    for (const f of [73.416, 110, 146.83, 220.35]) {
      const o = audio.createOscillator();
      o.frequency.value = f;
      o.connect(gain(bus, 0.065));
      o.start();
      voices.push(o);
    }
    audio.resume();
  }
  function cue(time, speed, flight, on) {
    if (!audio) return;
    const now = audio.currentTime;
    bus.gain.setTargetAtTime(on ? 0.62 : 0, now, 0.13);
    if (!on) return;
    air.frequency.setTargetAtTime(230 + speed * 16 + flight * 180, now, 0.4);
    const step = Math.floor(time / 2);
    if (step === beat) return;
    beat = step;
    const root = [146.83, 110, 130.81, 98, 146.83, 174.61][Math.floor(step / 3) % 6];
    for (const [i, o] of voices.entries())
      o.frequency.setTargetAtTime(root * [0.5, 0.75, 1, 1.503][i], now, 0.48);
    const bell = [440, 329.63, 293.66, 392, 523.25, 587.33, 659.25, 523.25, 440, 587.33][step % 10];
    note(bell, 0.071, 0.04);
    note(bell * 1.503, 0.024, 0.42);
    if (flight > 0.3) note(bell * 2, 0.022, 0.79);
  }
  return { enable, cue };
}
