import { createPaperStudio } from './engine.js';

const DEFAULT_FOLD = 90;
const MIN_FOLD = 10;
const MAX_FOLD = 90;
const DEFAULT_NEAR = 0.68;
const DEFAULT_MID = 0.38;

const canvas = document.getElementById('scene');
const titleInput = document.getElementById('title-input');
const playBtn = document.getElementById('play-btn');
const playBtnLabel = playBtn.querySelector('.btn-label');
const foldRange = document.getElementById('fold-range');
const foldValue = document.getElementById('fold-value');

const statusBar = document.getElementById('status-bar');
const statusText = document.getElementById('status-text');
const exportProgress = document.getElementById('export-progress');

const photoInput = document.getElementById('photo-input');
const photoBtn = document.getElementById('photo-btn');
const restoreBtn = document.getElementById('restore-btn');
const contourPanel = document.getElementById('contour-panel');
const nearRange = document.getElementById('near-range');
const nearValue = document.getElementById('near-value');
const midRange = document.getElementById('mid-range');
const midValue = document.getElementById('mid-value');

const saveFilmBtn = document.getElementById('save-film-btn');
const saveFilmBtnLabel = saveFilmBtn.querySelector('.btn-label');
const savePatternBtn = document.getElementById('save-pattern-btn');

let studio = null;
let busyTask = 'init';
let isCustomPhoto = false;

function clamp(value, min, max) {
  const num = Number(value);
  if (!Number.isFinite(num)) return min;
  return Math.min(max, Math.max(min, num));
}

function formatError(err) {
  if (err && typeof err.message === 'string' && err.message.trim()) {
    return err.message.trim();
  }
  if (typeof err === 'string' && err.trim()) {
    return err.trim();
  }
  return '操作未能完成，请稍后重试';
}

function updateRangeFill(input) {
  const min = Number(input.min);
  const max = Number(input.max);
  const val = Number(input.value);
  const ratio = max > min ? ((val - min) / (max - min)) * 100 : 0;
  input.style.setProperty('--range-progress', `${clamp(ratio, 0, 100)}%`);
}

function setStatus(message, tone = 'idle') {
  statusBar.dataset.tone = tone;
  statusText.textContent = message;
}

function syncControls() {
  const ready = Boolean(studio);
  const locked = !ready || busyTask !== null;

  titleInput.disabled = locked;
  playBtn.disabled = locked;
  playBtn.dataset.playing = busyTask === 'play' ? 'true' : 'false';
  foldRange.disabled = locked;
  photoBtn.disabled = locked;
  restoreBtn.hidden = !isCustomPhoto;
  restoreBtn.disabled = locked || !isCustomPhoto;
  contourPanel.hidden = !isCustomPhoto;
  nearRange.disabled = locked || !isCustomPhoto;
  midRange.disabled = locked || !isCustomPhoto;
  saveFilmBtn.disabled = locked;
  savePatternBtn.disabled = locked;
}

function setBusy(task, message) {
  busyTask = task;
  syncControls();
  if (message) {
    setStatus(message, 'busy');
  }
}

function clearBusy() {
  busyTask = null;
  syncControls();
}

function resetContourUI() {
  nearRange.value = String(DEFAULT_NEAR);
  midRange.value = String(DEFAULT_MID);
  nearValue.textContent = DEFAULT_NEAR.toFixed(2);
  midValue.textContent = DEFAULT_MID.toFixed(2);
  nearRange.setAttribute('aria-valuetext', DEFAULT_NEAR.toFixed(2));
  midRange.setAttribute('aria-valuetext', DEFAULT_MID.toFixed(2));
  updateRangeFill(nearRange);
  updateRangeFill(midRange);
}

function updateFoldUI(degrees) {
  const clamped = Math.round(clamp(degrees, MIN_FOLD, MAX_FOLD));
  foldRange.value = String(clamped);
  foldValue.textContent = `${clamped}°`;
  foldRange.setAttribute('aria-valuetext', `${clamped} 度`);
  updateRangeFill(foldRange);
  return clamped;
}

function clearErrorIfRecovered() {
  if (statusBar.dataset.tone === 'error') {
    setStatus('就绪', 'idle');
  }
}

function callSafely(action, errorPrefix) {
  try {
    const result = action();
    if (result && typeof result.then === 'function') {
      result.then(clearErrorIfRecovered, (err) => {
        setStatus(`${errorPrefix}：${formatError(err)}`, 'error');
      });
    } else {
      clearErrorIfRecovered();
    }
  } catch (err) {
    setStatus(`${errorPrefix}：${formatError(err)}`, 'error');
  }
}

/* Initial UI values */
updateFoldUI(DEFAULT_FOLD);
resetContourUI();
syncControls();

/* Event bindings */
titleInput.addEventListener('input', () => {
  if (!studio || busyTask !== null) return;
  const nextTitle = titleInput.value;
  callSafely(() => studio.setTitle(nextTitle), '更新题名失败');
});

foldRange.addEventListener('input', () => {
  const degrees = updateFoldUI(foldRange.value);
  if (!studio || busyTask !== null) return;
  callSafely(() => studio.setFold(degrees), '调整折纸角度失败');
});

playBtn.addEventListener('click', async () => {
  if (!studio || busyTask !== null) return;
  playBtnLabel.textContent = '播放中…';
  setBusy('play', '正在播放五秒开场…');
  try {
    await studio.play();
    setStatus('开场播放完成，可继续拖拽查看', 'idle');
  } catch (err) {
    setStatus(`播放开场失败：${formatError(err)}`, 'error');
  } finally {
    playBtnLabel.textContent = '播放开场';
    clearBusy();
  }
});

photoBtn.addEventListener('click', () => {
  if (!studio || busyTask !== null) return;
  photoInput.click();
});

photoInput.addEventListener('change', async () => {
  const file = photoInput.files && photoInput.files[0];
  photoInput.value = '';
  if (!file || !studio || busyTask !== null) return;

  setBusy('photo', '正在载入本地照片…');
  try {
    await studio.loadPhoto(file);
    isCustomPhoto = true;
    resetContourUI();
    setStatus('已载入本地照片，可微调前景与中景切线', 'idle');
  } catch (err) {
    setStatus(`载入照片失败：${formatError(err)}`, 'error');
  } finally {
    clearBusy();
  }
});

restoreBtn.addEventListener('click', async () => {
  if (!studio || busyTask !== null || !isCustomPhoto) return;
  setBusy('restore', '正在恢复示例街巷…');
  try {
    await studio.restoreSample();
    isCustomPhoto = false;
    resetContourUI();
    setStatus('已恢复示例街巷', 'idle');
  } catch (err) {
    setStatus(`恢复示例失败：${formatError(err)}`, 'error');
  } finally {
    clearBusy();
  }
});

function handleContourChange() {
  const near = clamp(nearRange.value, 0, 1);
  const mid = clamp(midRange.value, 0, 1);
  nearValue.textContent = near.toFixed(2);
  midValue.textContent = mid.toFixed(2);
  nearRange.setAttribute('aria-valuetext', near.toFixed(2));
  midRange.setAttribute('aria-valuetext', mid.toFixed(2));
  updateRangeFill(nearRange);
  updateRangeFill(midRange);

  if (!studio || busyTask !== null || !isCustomPhoto) return;
  callSafely(() => studio.setContours(near, mid), '调整层次切线失败');
}

nearRange.addEventListener('input', handleContourChange);
midRange.addEventListener('input', handleContourChange);

savePatternBtn.addEventListener('click', async () => {
  if (!studio || busyTask !== null) return;
  setBusy('pattern', '正在生成 A4 折纸图纸…');
  try {
    await studio.savePattern();
    setStatus('A4 折纸图纸 (PDF) 已导出', 'idle');
  } catch (err) {
    setStatus(`导出图纸失败：${formatError(err)}`, 'error');
  } finally {
    clearBusy();
  }
});

saveFilmBtn.addEventListener('click', async () => {
  if (!studio || busyTask !== null) return;
  exportProgress.hidden = false;
  exportProgress.value = 0;
  saveFilmBtnLabel.textContent = '导出短片中 0%';
  setBusy('film', '正在导出 720×1280 短片 0%，请稍候…');

  try {
    await studio.saveFilm((progress) => {
      const p = clamp(progress, 0, 1);
      const pct = Math.round(p * 100);
      exportProgress.value = p;
      saveFilmBtnLabel.textContent = `导出短片中 ${pct}%`;
      setStatus(`正在导出 720×1280 短片 ${pct}%，请稍候…`, 'busy');
    });
    exportProgress.value = 1;
    setStatus('720×1280 短片 (MP4) 已导出', 'idle');
  } catch (err) {
    setStatus(`导出短片失败：${formatError(err)}`, 'error');
  } finally {
    exportProgress.hidden = true;
    exportProgress.value = 0;
    saveFilmBtnLabel.textContent = '导出 720×1280 短片 (MP4)';
    clearBusy();
  }
});

/* Bootstrap engine */
async function initStudio() {
  setBusy('init', '正在准备纸上街巷…');
  try {
    studio = await createPaperStudio(canvas);
    try {
      await studio.setTitle(titleInput.value);
      setStatus('就绪，可拖拽舞台或播放开场', 'idle');
    } catch (titleErr) {
      setStatus(`设置初始题名失败：${formatError(titleErr)}`, 'error');
    }
  } catch (err) {
    studio = null;
    setStatus(`模型初始化失败：${formatError(err)}`, 'error');
  } finally {
    clearBusy();
  }
}

initStudio();
