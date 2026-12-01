import { createShadowStudio } from './engine.js';

const MIN_ANGLE = 0;
const MAX_ANGLE = 90;

const canvas = document.getElementById('scene');
const angleRange = document.getElementById('angle-range');
const angleReadout = document.getElementById('angle-readout');
const angleCatBtn = document.getElementById('angle-cat');
const angleMidBtn = document.getElementById('angle-mid');
const angleMountainBtn = document.getElementById('angle-mountain');
const lightParallelBtn = document.getElementById('light-parallel');
const lightLampBtn = document.getElementById('light-lamp');
const playBtn = document.getElementById('play-btn');
const saveModelBtn = document.getElementById('save-model-btn');
const saveFilmBtn = document.getElementById('save-film-btn');
const statusText = document.getElementById('status-text');
const progressRail = document.getElementById('progress-rail');
const progressFill = document.getElementById('progress-fill');

const stopButtons = [
  { el: angleCatBtn, angle: 0 },
  { el: angleMidBtn, angle: 45 },
  { el: angleMountainBtn, angle: 90 },
];

const interactiveControls = [
  angleRange,
  angleCatBtn,
  angleMidBtn,
  angleMountainBtn,
  lightParallelBtn,
  lightLampBtn,
  playBtn,
  saveModelBtn,
  saveFilmBtn,
];

let studio = null;
let currentAngle = 0;
let currentLight = 'parallel';
let isBusy = false;

function clampAngle(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return currentAngle;
  return Math.min(MAX_ANGLE, Math.max(MIN_ANGLE, numeric));
}

function setStatus(message, state = 'ready') {
  statusText.textContent = message;
  statusText.dataset.state = state;
}

function setProgress(fraction) {
  if (typeof fraction !== 'number' || !Number.isFinite(fraction)) {
    progressRail.hidden = true;
    progressFill.style.width = '0%';
    return;
  }
  const clamped = Math.min(1, Math.max(0, fraction));
  progressRail.hidden = false;
  progressFill.style.width = `${Math.round(clamped * 100)}%`;
}

function syncAngleUI(degrees) {
  const clamped = clampAngle(degrees);
  currentAngle = clamped;

  const rounded = Math.round(clamped);
  const pct = ((clamped - MIN_ANGLE) / (MAX_ANGLE - MIN_ANGLE)) * 100;

  angleRange.value = String(rounded);
  angleRange.setAttribute('aria-valuenow', String(rounded));
  angleRange.style.setProperty('--angle-pct', `${pct.toFixed(2)}%`);
  angleReadout.textContent = `${rounded}°`;

  for (const { el, angle } of stopButtons) {
    const active = Math.abs(clamped - angle) < 0.5;
    el.classList.toggle('is-active', active);
    el.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
}

function syncLightUI(mode) {
  currentLight = mode === 'lamp' ? 'lamp' : 'parallel';
  const isParallel = currentLight === 'parallel';

  lightParallelBtn.classList.toggle('is-active', isParallel);
  lightParallelBtn.setAttribute('aria-pressed', isParallel ? 'true' : 'false');

  lightLampBtn.classList.toggle('is-active', !isParallel);
  lightLampBtn.setAttribute('aria-pressed', !isParallel ? 'true' : 'false');
}

function setBusy(busy, activeButton = null) {
  isBusy = busy;
  for (const control of interactiveControls) {
    control.disabled = busy || !studio;
  }
  if (activeButton) {
    activeButton.setAttribute('aria-busy', busy ? 'true' : 'false');
  } else {
    playBtn.removeAttribute('aria-busy');
    saveModelBtn.removeAttribute('aria-busy');
    saveFilmBtn.removeAttribute('aria-busy');
  }
}

function applyAngleFromUser(degrees) {
  if (!studio || isBusy) return;
  const clamped = clampAngle(degrees);
  syncAngleUI(clamped);
  try {
    studio.setAngle(clamped);
  } catch (err) {
    setStatus(`角度更新失败：${err?.message || '请重试'}`, 'error');
  }
}

function applyLightFromUser(mode) {
  if (!studio || isBusy) return;
  const next = mode === 'lamp' ? 'lamp' : 'parallel';
  syncLightUI(next);
  try {
    studio.setLight(next);
    const label = next === 'parallel' ? '平行日光' : '近距台灯';
    setStatus(`光源已切换为${label}。`, 'ready');
  } catch (err) {
    setStatus(`光源切换失败：${err?.message || '请重试'}`, 'error');
  }
}

// Listen to direct stage drag updates without resetting the engine
canvas.addEventListener('sculpture-angle', (event) => {
  const raw = typeof event.detail === 'number' ? event.detail : Number(event.detail);
  if (!Number.isFinite(raw)) return;
  syncAngleUI(raw);
});

angleRange.addEventListener('input', (event) => {
  applyAngleFromUser(event.target.value);
});

for (const { el, angle } of stopButtons) {
  el.addEventListener('click', () => {
    applyAngleFromUser(angle);
  });
}

lightParallelBtn.addEventListener('click', () => {
  applyLightFromUser('parallel');
});

lightLampBtn.addEventListener('click', () => {
  applyLightFromUser('lamp');
});

playBtn.addEventListener('click', async () => {
  if (!studio || isBusy) return;
  const initialAngle = currentAngle;
  setBusy(true, playBtn);
  setStatus('正在播放八秒揭晓，旋转完成后将回到当前角度…', 'busy');
  setProgress(0);

  try {
    await studio.play((deg) => {
      syncAngleUI(deg);
      const pct = clampAngle(deg) / MAX_ANGLE;
      setProgress(pct);
      setStatus(`正在揭晓：${Math.round(clampAngle(deg))}°`, 'busy');
    });
    syncAngleUI(initialAngle);
    setStatus('八秒揭晓完成，已恢复初始角度。', 'ready');
  } catch (err) {
    syncAngleUI(initialAngle);
    setStatus(`播放未完成：${err?.message || '可重试或直接查看示例影片'}`, 'error');
  } finally {
    setProgress(null);
    setBusy(false, playBtn);
  }
});

saveModelBtn.addEventListener('click', async () => {
  if (!studio || isBusy) return;
  setBusy(true, saveModelBtn);
  setStatus('正在生成当前雕塑的 STL 模型…', 'busy');

  try {
    await Promise.resolve(studio.saveSTL());
    setStatus('STL 模型已开始下载。', 'ready');
  } catch (err) {
    setStatus(`STL 导出失败：${err?.message || '可直接下载示例 STL'}`, 'error');
  } finally {
    setBusy(false, saveModelBtn);
  }
});

saveFilmBtn.addEventListener('click', async () => {
  if (!studio || isBusy) return;
  setBusy(true, saveFilmBtn);
  setProgress(0);
  setStatus('正在录制 720×1280 竖屏影像：0%', 'busy');

  try {
    await studio.saveFilm((progress) => {
      const fraction = Number.isFinite(progress) ? Math.min(1, Math.max(0, progress)) : 0;
      setProgress(fraction);
      setStatus(`正在录制 720×1280 竖屏影像：${Math.round(fraction * 100)}%`, 'busy');
    });
    setStatus('竖屏影像已生成并开始下载。', 'ready');
  } catch (err) {
    setStatus(`影像导出失败：${err?.message || '可直接查看示例影片'}`, 'error');
  } finally {
    setProgress(null);
    setBusy(false, saveFilmBtn);
  }
});

async function init() {
  syncAngleUI(0);
  syncLightUI('parallel');
  setBusy(true);
  setStatus('正在初始化光学台…', 'busy');

  try {
    studio = await createShadowStudio(canvas);
    syncAngleUI(0);
    syncLightUI('parallel');
    setBusy(false);
    setStatus('就绪：拖动雕塑画面或调节转角，在 0° 猫与 90° 山之间切换。', 'ready');
  } catch (err) {
    studio = null;
    setBusy(false);
    setStatus(
      `光学台初始化失败：${err?.message || '浏览器可能不支持当前渲染环境'}。仍可直接下载示例 STL 或查看示例影片。`,
      'error'
    );
  }
}

init();
