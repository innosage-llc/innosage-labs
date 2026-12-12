import {
  story,
  demoTrace,
  clamp,
  mix,
  runtime,
  clock,
  sample,
  closestShot,
  beats,
  captions,
} from './model.js';
import { boulevard, particles, windows } from './world.js';
import { lightTrail } from './trace.js';
import { soundscape } from './score.js';

const $ = (id) => document.getElementById(id);
const all = (sel) => Array.from(document.querySelectorAll(sel));
const pressed = (el, on) => el.setAttribute('aria-pressed', String(on));
const text = (id, s) => {
  if ($(id).textContent !== s) $(id).textContent = s;
};
const packageNode = $('package');
const local = packageNode.textContent.trim().startsWith('{')
  ? JSON.parse(packageNode.textContent)
  : null;
packageNode.remove();
const trace = local?.trace || demoTrace(),
  duration = local?.duration || 32;
const spans = local
  ? local.views.map((s) => [s.poses[0][0], s.poses.at(-1)[0]])
  : [
      [4, 12],
      [23, 31],
    ];
const v = $('video'),
  input = $('seek'),
  zone = $('gesture'),
  about = $('about');
const score = soundscape();
let mode = 'cover',
  view = 'street',
  playing = false,
  track = 0,
  position = 0,
  shot = 0;
let direction = 0,
  target = 0,
  angle = 0.67,
  elevation = 0.45,
  zoom = 1,
  split = 0.5;
let comparing = false,
  volume = false,
  dirty = true,
  loaded = !local,
  error = false;
let still = ($('quiet').checked = matchMedia('(prefers-reduced-motion: reduce)').matches);
let previous = performance.now(),
  current,
  drag = null,
  stage,
  points;
const trail = lightTrail($('trail'), trace, !local);
const names = ['Front', 'Right', 'Rear', 'Left'];
const mod = (v, n) => ((v % n) + n) % n;
const round = (v) => Math.round(v).toLocaleString('en-US');
const coverTime = local ? mix(...spans[0], 0.66) : 7;
const available = () => !!points;
const range = () => (mode === 'film' ? [0, runtime] : view === 'space' ? spans[shot] : [0, duration]);
const cursor = () => (mode === 'film' ? track : position);
const say = (msg) => {
  $('fallback').hidden = false;
  text('fallback', msg);
};
const mark = () => {
  dirty = true;
};
function init() {
  try {
    stage = local ? windows($('street'), v) : boulevard($('street'));
    if (stage) points = particles($('cloud'), local?.views || [stage.points()], trace, !local);
  } catch (e) {
    console.error(e);
  }
  if (!points) {
    say('WebGL 2 is unavailable. Use the route diagram' + (local ? ' and four video views.' : '.'));
    document.querySelector('[data-view=space]').disabled = true;
    if (!stage) {
      for (const n of ['street', 'grid'])
        document.querySelector('[data-view=' + n + ']').disabled = true;
    }
  }
  if (local) {
    v.onloadeddata = () => {
      loaded = true;
      mark();
    };
    v.onseeked = v.oncanplay = mark;
    v.onerror = () => {
      error = true;
      loaded = true;
      comparing = false;
      for (const n of ['street', 'grid'])
        document.querySelector('[data-view=' + n + ']').disabled = true;
      $('compare').disabled = true;
      $('sourceAudio').checked = false;
      $('recorded').hidden = true;
      say(
        'Keep views.mp4 next to Afterlight.html. ' +
          (points ? 'Point clouds and the route are still available.' : 'Use the route diagram.'),
      );
      if (mode === 'free' && view !== 'space') freeView('route');
      controls();
    };
    v.src = 'views.mp4';
  }
  text('edition', local ? 'Local recording  /  Four cameras' : 'Original study  /  Synthetic city');
  text(
    'aboutText',
    local
      ? 'Four directional cameras share one timeline. Two short rear-camera reconstructions use real tracked features. Distance comes from displayed speed. The three bends in the route diagram are schematic. There is no GPS.'
      : 'This twilight boulevard, its traffic and sound are generated locally. The particles sample the same static geometry. The route follows a fictional drive. No private footage or maps are used.',
  );
  $('recorded').hidden = !local;
  if (!local) {
    textShot(0, 'Crossing');
    textShot(1, 'Boulevard');
  }
  resize();
  controls();
  requestAnimationFrame(tick);
}
function textShot(i, s) {
  document.querySelector('[data-shot="' + i + '"]').textContent = s;
}
function resize() {
  const w = zone.clientWidth,
    h = zone.clientHeight;
  stage?.size(w, h);
  points?.size(w, h);
  trail.size(w, h);
  mark();
}
window.addEventListener('resize', resize);
function controls() {
  document.body.dataset.mode = mode;
  pressed($('free'), mode === 'free');
  pressed($('film'), mode === 'film');
  for (const b of all('[data-view]')) pressed(b, b.dataset.view === view);
  for (const b of all('[data-shot]')) pressed(b, +b.dataset.shot === shot);
  pressed($('compare'), comparing);
  text('compare', comparing ? 'Orbit' : 'Compare');
  const free = mode === 'free';
  $('directions').hidden = !free || view !== 'street';
  $('shots').hidden = !free || view !== 'space';
  $('wipe').hidden = !free || view !== 'space' || !comparing;
  $('quad').hidden = !free || view !== 'grid';
  $('playShape').setAttribute('d', playing ? 'M5 4H10V20H5ZM14 4H19V20H14Z' : 'M6 3L21 12L6 21Z');
  $('play').setAttribute('aria-label', playing ? 'Pause' : 'Play');
  $('play').setAttribute('aria-pressed', String(playing));
  const [lo, hi] = range();
  input.min = lo;
  input.max = hi;
  text('total', clock(Math.round(hi)));
  const stops = mode === 'film' ? beats.slice(1, -1) : view === 'space' ? [] : spans.flat();
  $('marks').replaceChildren(
    ...stops.map((x) => {
      const tick = document.createElement('i');
      tick.style.left = (100 * (x - lo)) / (hi - lo) + '%';
      return tick;
    }),
  );
  zone.style.cursor = comparing ? 'ew-resize' : free && view !== 'grid' ? 'grab' : 'pointer';
  mark();
}
function setPlaying(on) {
  if (on && cursor() >= range()[1] - 0.01) seek(range()[0]);
  playing = on;
  previous = performance.now();
  controls();
}
function seek(t) {
  const val = clamp(t, ...range());
  if (mode === 'film') track = val;
  else position = val;
  mark();
}
function resetCamera() {
  angle = 0.67;
  elevation = 0.45;
  zoom = 1;
  split = 0.5;
  comparing = false;
  direction = target = local ? 2 : 0;
  trail.adjust(0, 1);
  mark();
}
function freeView(name, selected) {
  if ((!stage || error) && (name === 'street' || name === 'grid')) name = 'route';
  if (name === 'space' && !points) name = 'route';
  if (mode !== 'free') {
    position = mode === 'cover' ? coverTime : (current || evaluate()).source;
    playing = false;
    mode = 'free';
  }
  view = name;
  resetCamera();
  if (view === 'space') {
    shot = selected ?? closestShot(spans, position);
    const [lo, hi] = spans[shot];
    if (position < lo || position > hi || selected !== undefined) position = mix(lo, hi, 0.61);
    direction = target = 2;
  }
  controls();
}
function home() {
  mode = 'cover';
  playing = false;
  track = 0;
  resetCamera();
  controls();
}
function film(restart = false) {
  if (restart) track = 0;
  mode = 'film';
  comparing = false;
  setPlaying(true);
}
function toggle() {
  if (mode === 'cover') film(true);
  else setPlaying(!playing);
}
function sound() {
  volume = !volume;
  if (volume) score.enable();
  pressed($('audio'), volume);
  $('audio').querySelector('span').textContent = volume ? 'Sound on' : 'Sound off';
  mark();
}
function turn(n) {
  target += mod(n - target + 2, 4) - 2;
  if (still) direction = target;
  mark();
}
function sync(t, moving, hide) {
  if (!local || error || !loaded) return;
  const sourceSound = $('sourceAudio').checked && mode === 'free' && volume;
  v.muted = !sourceSound;
  if (!moving || hide) {
    if (!v.paused) v.pause();
  }
  if (hide) return;
  // Match the closing slow motion instead of repeatedly seeking the decoder.
  const rate = mode === 'film' && track >= 36 ? (duration - 0.05 - mix(...spans[1], 0.57)) / 10 : 1;
  const desired = clamp(rate, 0.25, 4);
  if (Math.abs(v.playbackRate - desired) > 0.001) v.playbackRate = desired;
  const drift = Math.abs(v.currentTime - t);
  if (!v.seeking && drift > (moving ? 0.115 : 0.0175)) v.currentTime = t;
  if (moving && v.paused && v.readyState >= 2) {
    v.play().catch((e) => {
      if (e.name !== 'AbortError' && sourceSound) {
        $('sourceAudio').checked = false;
        mark();
      }
    });
  }
}
function evaluate() {
  if (mode === 'film') return story(track, spans, duration, still);
  if (mode === 'cover')
    return {
      source: coverTime,
      angle: local ? 2 : 0,
      space: 0,
      aerial: stage ? 0 : 1,
      phase: 0,
      shot: 0,
    };
  return {
    source: position,
    angle: direction,
    space: view === 'space' ? 1 : 0,
    aerial: view === 'route' ? 1 : 0,
    shot,
    phase: 0,
    azimuth: angle,
    elevation,
    orbit: comparing ? 0 : 1,
    lift: 0,
  };
}
function render() {
  const state = (current = evaluate());
  const guided = mode === 'film',
    free = mode === 'free';
  const frozen = guided && track >= 13.5 && track < 36;
  const wipe = free && view === 'space' && comparing && !error;
  const grid = free && view === 'grid';
  const { source, angle: yaw, phase, space } = state;
  // If a layer is unavailable, use the route only for that part of the film.
  let aerial = state.aerial;
  if (!points) aerial = Math.max(aerial, space);
  if (!stage || error) aerial = points ? Math.max(aerial, 1 - space) : 1;
  const row = sample(trace, source);
  const timer = guided ? track : source;
  const hidden = guided && track > 24 && track < 33;
  sync(source, playing && !frozen, hidden);
  if (volume || !playing)
    score.cue(timer, row[1], space, playing && volume && !(local && free && $('sourceAudio').checked));
  else score.cue(0, 0, 0, false);
  const street = $('street'),
    cloud = $('cloud'),
    map = $('trail');
  const visible = available() && space > 0.001 && aerial < 0.999;
  const needed = wipe || (space < 0.999 && aerial < 0.999);
  // A seek to the title frame can drop readyState immediately after loadeddata.
  // Hide the opening curtain only once the active surface can actually be drawn.
  const ready = !local || (loaded && !v.seeking && v.readyState >= 2);
  if (needed && stage && ready && !error) stage.render(source, row[2], yaw, grid);
  if (ready || !needed || error) $('wait').hidden = true;
  street.style.opacity = needed ? '1' : '0';
  let count = 0;
  if (visible) count = points.render(state, timer, still, free ? zoom : 1);
  cloud.style.opacity = visible ? String(space) : '0';
  cloud.style.clipPath = wipe ? 'inset(0 0 0 ' + split * 100 + '%)' : 'none';
  $('wipe').style.left = split * 100 + '%';
  if (aerial > 0 || !stage) trail.render(source, timer, still);
  map.style.opacity = stage ? String(aerial) : '1';
  if (mode === 'cover') return;
  const q = cursor(),
    [lo, hi] = range();
  input.value = q;
  $('progress').style.width = clamp((q - lo) / (hi - lo)) * 100 + '%';
  text('time', clock(q));
  text('speed', round(row[1]));
  text('distance', (local ? '≈ ' : '') + round(row[2]));
  if (guided) {
    text('chapter', String(phase + 1).padStart(2, '0') + '  /  08');
    text('caption', track === runtime ? 'Once more?' : captions[phase]);
    const fade = clamp(Math.min((track - beats[phase]) / 0.65, (beats[phase + 1] - track) / 0.5));
    $('filmText').style.opacity = still || track >= runtime ? 1 : fade;
  }
  if (free)
    for (const b of all('[data-direction]'))
      pressed(b, mod(Math.round(direction), 4) === +b.dataset.direction);
  let legend = '';
  if (aerial > 0.5) legend = local ? 'Route sketch · No GPS' : 'Illustrative route';
  else if (visible)
    legend = wipe ? 'Drag to compare' : (free ? 'Drag to orbit · ' : '') + round(count) + ' points';
  else if (grid) legend = 'Four directions';
  else if (free) legend = 'Drag to turn';
  else if (phase <= 2) legend = names[mod(Math.round(yaw), 4)] + '  /  ' + round(row[1]) + ' km/h';
  if (!stage) legend = 'Illustrative route';
  text('legend', legend);
}
function tick(ts) {
  const dt = Math.max(0, (ts - previous) / 1000);
  previous = ts;
  if (playing && loaded) {
    const next = cursor() + dt,
      [lo, hi] = range();
    if (next >= hi) {
      if (mode === 'free' && view === 'space') seek(lo);
      else {
        seek(hi);
        setPlaying(false);
      }
    } else seek(next);
  }
  if (!drag && Math.abs(direction - target) > 0.0001) {
    direction = mix(direction, target, 1 - Math.exp(-dt * 11));
    if (Math.abs(direction - target) < 0.001) direction = target;
    mark();
  }
  if (dirty) {
    dirty = false;
    render();
  }
  requestAnimationFrame(tick);
}
$('start').onclick = () => film(true);
$('film').onclick = () => film(false);
$('explore').onclick = $('free').onclick = () => freeView('street');
$('play').onclick = toggle;
$('home').onclick = home;
$('again').onclick = () => {
  seek(range()[0]);
  setPlaying(true);
};
$('audio').onclick = sound;
$('expand').onclick = () =>
  document.fullscreenElement
    ? document.exitFullscreen()
    : document.documentElement.requestFullscreen?.();
$('expand').hidden = !document.fullscreenEnabled;
$('info').onclick = () => {
  setPlaying(false);
  about.showModal();
};
for (const b of about.querySelectorAll('button')) b.onclick = () => about.close();
$('quiet').onchange = (e) => {
  still = e.target.checked;
  mark();
};
$('sourceAudio').onchange = mark;
for (const b of all('[data-view]')) b.onclick = () => freeView(b.dataset.view);
for (const b of all('[data-direction]')) b.onclick = () => turn(+b.dataset.direction);
for (const b of all('[data-shot]')) b.onclick = () => freeView('space', +b.dataset.shot);
$('compare').onclick = () => {
  comparing = !comparing;
  direction = target = 2;
  controls();
};
$('reset').onclick = () => {
  resetCamera();
  controls();
};
input.oninput = () => seek(Number(input.value));
const contacts = new Map();
function separation() {
  const [a, b] = contacts.values();
  return Math.hypot(a.x - b.x, a.y - b.y);
}
zone.onpointerdown = (e) => {
  zone.setPointerCapture(e.pointerId);
  contacts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (contacts.size === 1)
    drag = { x: e.clientX, y: e.clientY, dir: direction, angle, el: elevation, zoom, moved: false };
  if (contacts.size === 2 && drag) {
    drag.pinch = separation();
    drag.zoom = zoom;
    drag.moved = true;
  }
};
zone.onpointermove = (e) => {
  if (!contacts.has(e.pointerId) || !drag) return;
  contacts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  const dx = e.clientX - drag.x,
    dy = e.clientY - drag.y;
  if (Math.hypot(dx, dy) > 5) drag.moved = true;
  if (drag.moved && mode === 'film') {
    const pose = current;
    freeView(pose.aerial > 0.5 ? 'route' : pose.space > 0.5 ? 'space' : 'street');
    if (view === 'street') direction = target = drag.dir = pose.angle;
    if (view === 'space') {
      angle = drag.angle = pose.azimuth;
      elevation = drag.el = pose.elevation;
    }
  }
  if (!drag.moved || mode !== 'free') return;
  if (view === 'space') {
    if (comparing) split = clamp(e.clientX / innerWidth, 0.015, 0.985);
    else if (contacts.size === 2)
      zoom = clamp((drag.zoom * drag.pinch) / Math.max(1, separation()), 0.22, 2.55);
    else if (!drag.pinch) {
      angle = drag.angle + dx * 0.006;
      elevation = clamp(drag.el + dy * 0.005, -0.15, 1.51);
    }
  }
  if (view === 'street') direction = target = drag.dir - dx / (innerWidth * 0.55);
  if (view === 'route') {
    angle = drag.angle + dx * 0.005;
    trail.adjust(angle - 0.67, 1);
  }
  mark();
};
function release(e) {
  contacts.delete(e.pointerId);
  if (contacts.size || !drag) return;
  const moved = drag.moved;
  drag = null;
  if (!moved && e.type === 'pointerup') {
    if (comparing) {
      split = clamp(e.clientX / innerWidth, 0.015, 0.985);
      mark();
    } else toggle();
  }
  if (mode === 'free' && view === 'street') turn(Math.round(direction));
}
zone.onpointerup = zone.onpointercancel = release;
zone.onwheel = (e) => {
  if (mode === 'free' && view === 'space' && !comparing) {
    e.preventDefault();
    zoom = clamp(zoom * Math.exp(0.0014 * e.deltaY), 0.22, 2.55);
    mark();
  }
};
window.addEventListener('keydown', (e) => {
  if (about.open || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === ' ') {
    e.preventDefault();
    toggle();
  }
  if (e.key === 'Escape' && !document.fullscreenElement) home();
  if (e.key === 'm') sound();
  if (e.key === 'f') $('expand').click();
  if (mode !== 'cover' && ['ArrowRight', 'ArrowLeft'].includes(e.key)) {
    e.preventDefault();
    seek(cursor() + (e.key === 'ArrowLeft' ? -1 : 1) * (view === 'space' ? 1 : 3));
  }
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden && playing) {
    setPlaying(false);
    v.pause();
    score.cue(0, 0, 0, false);
  }
});
init();
