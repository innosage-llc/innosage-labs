import { PaperStage } from './stage.js';
import { photoSource, sampleArt, titleText, userArt } from './art.js';
import { makePattern } from './pattern.js';
import { makeFilm, download } from './film.js';
import { SECONDS } from './model.js';

export async function createPaperStudio(canvas) {
  let art = await sampleArt(),
    title = '巷口早餐',
    degrees = 90;
  let stage;
  try {
    stage = new PaperStage(canvas);
  } catch {
    throw new Error('需要支持 WebGL 2 的浏览器。可先下载示例影片和图纸。');
  }
  let filmActive = false;
  function resize() {
    const r = canvas.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    stage.setSize(
      Math.round(r.width),
      Math.round(r.height),
      Math.min(window.devicePixelRatio || 1, 2),
    );
    if (!filmActive) stage.home();
  }
  function rebuild() {
    stage.setModel(art, title);
    stage.setFold(degrees);
    stage.draw();
  }
  stage.setModel(art, title);
  resize();
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  return {
    setFold(value) {
      degrees = Math.min(90, Math.max(10, Number(value) || 10));
      stage.setFold(degrees);
      stage.draw();
    },
    setTitle(value) {
      const next = titleText(value);
      if (next !== title) {
        title = next;
        rebuild();
      }
    },
    async loadPhoto(file) {
      const photo = await photoSource(file);
      art = userArt(photo);
      rebuild();
      stage.home();
    },
    async restoreSample() {
      art = await sampleArt();
      rebuild();
      stage.home();
    },
    setContours(near, mid) {
      if (!art.isSample) {
        art = userArt(art.photo, near, mid);
        rebuild();
      }
    },
    async play() {
      if (filmActive) return;
      const position = stage.camera.position.clone(),
        target = stage.controls.target.clone();
      const min = stage.controls.minDistance,
        max = stage.controls.maxDistance;
      filmActive = true;
      stage.controls.enabled = false;
      try {
        const start = performance.now();
        await new Promise((resolve) => {
          function draw(now) {
            const t = Math.min(1, (now - start) / (SECONDS * 1000));
            stage.filmFrame(t);
            if (t === 1) resolve();
            else requestAnimationFrame(draw);
          }
          requestAnimationFrame(draw);
        });
      } finally {
        filmActive = false;
        stage.controls.enabled = true;
        stage.setFold(degrees);
        stage.controls.target.copy(target);
        stage.camera.position.copy(position);
        stage.controls.minDistance = min;
        stage.controls.maxDistance = max;
        stage.controls.update();
        stage.draw();
      }
    },
    async savePattern() {
      download(makePattern(art, title), 'paper-street.pdf');
    },
    async saveFilm(progress) {
      download(await makeFilm(art, title, progress), 'paper-street.mp4');
    },
    dispose() {
      observer.disconnect();
      stage.dispose();
    },
  };
}
