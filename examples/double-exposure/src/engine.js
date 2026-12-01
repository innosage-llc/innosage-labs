import solid from './solid.json';
import { Bench } from './bench.js';
import { writeSTL } from './mesh.js';
import { makeFilm, download, score } from './film.js';
import { revealAngle, SECONDS } from './optics.js';

export async function createShadowStudio(canvas) {
  let bench;
  try {
    bench = new Bench(canvas);
  } catch {
    throw new Error('当前浏览器无法打开 WebGL 2。仍可下载样片与模型。');
  }
  let angle = 0,
    light = 'parallel',
    playing = false,
    exporting = false,
    drag = null,
    raf = 0;
  const draw = () => bench.draw(angle, light);
  function resize() {
    const rect = canvas.getBoundingClientRect(),
      dpr = Math.min(devicePixelRatio || 1, 2);
    if (rect.width < 1 || rect.height < 1) return;
    canvas.width = Math.max(2, Math.round(rect.width * dpr));
    canvas.height = Math.max(2, Math.round(rect.height * dpr));
    draw();
  }
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  resize();
  const setAngle = (value) => {
    value = Number(value);
    if (Number.isFinite(value)) {
      angle = Math.min(90, Math.max(0, value));
      draw();
    }
  };
  function down(e) {
    if (playing || exporting || drag || e.button !== 0) return;
    drag = { id: e.pointerId, x: e.clientX, value: angle };
    canvas.setPointerCapture(e.pointerId);
  }
  function move(e) {
    if (!drag || drag.id !== e.pointerId) return;
    setAngle(
      drag.value +
        ((e.clientX - drag.x) * 110) / canvas.getBoundingClientRect().width,
    );
    canvas.dispatchEvent(new CustomEvent('sculpture-angle', { detail: angle }));
  }
  function up(e) {
    if (drag?.id === e.pointerId) drag = null;
  }
  canvas.addEventListener('pointerdown', down);
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('lostpointercapture', up);
  return {
    setAngle,
    setLight(value) {
      light = value === 'lamp' ? 'lamp' : 'parallel';
      draw();
    },
    async play(onAngle = () => {}) {
      if (playing || exporting) return;
      playing = true;
      const saved = angle;
      let audio, source;
      try {
        try {
          audio = new AudioContext();
          await audio.resume();
          source = audio.createBufferSource();
          source.buffer = score();
          source.connect(audio.destination);
          source.start();
        } catch {
          /* Visual playback works with audio disabled. */
        }
        const start = performance.now();
        await new Promise((resolve) => {
          function tick(now) {
            const t = Math.min(1, (now - start) / (SECONDS * 1000));
            setAngle(revealAngle(t));
            onAngle(angle);
            if (t >= 1) resolve();
            else raf = requestAnimationFrame(tick);
          }
          raf = requestAnimationFrame(tick);
        });
      } finally {
        source?.disconnect();
        if (audio && audio.state !== 'closed')
          await audio.close().catch(() => {});
        playing = false;
        setAngle(saved);
        onAngle(saved);
      }
    },
    saveSTL() {
      download(
        new Blob([writeSTL(solid)], { type: 'model/stl' }),
        'mountain-cat.stl',
      );
    },
    async saveFilm(progress) {
      if (playing || exporting) return;
      exporting = true;
      try {
        download(await makeFilm(light, progress), 'double-exposure.mp4');
      } finally {
        exporting = false;
      }
    },
    dispose() {
      cancelAnimationFrame(raf);
      observer.disconnect();
      canvas.removeEventListener('pointerdown', down);
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('lostpointercapture', up);
      bench.dispose();
    },
  };
}
