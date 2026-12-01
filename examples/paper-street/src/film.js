import {
  BufferTarget,
  CanvasSource,
  Mp4OutputFormat,
  Output,
  canEncodeVideo,
} from 'mediabunny';
import { PaperStage } from './stage.js';
import { FPS, FRAME_COUNT, cubic01 } from './model.js';

export function download(blob, name) {
  const url = URL.createObjectURL(blob),
    a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30000);
}
export function filmCanvas(art, title, width = 720, height = 1280) {
  const projection = document.createElement('canvas');
  const stage = new PaperStage(projection, false);
  stage.setSize(width, height);
  stage.setModel(art, title);
  const sheet = document.createElement('canvas');
  sheet.width = width;
  sheet.height = height;
  const g = sheet.getContext('2d', { alpha: false });
  return {
    canvas: sheet,
    dispose: () => stage.dispose(),
    render(t) {
      stage.filmFrame(t);
      g.drawImage(projection, 0, 0, width, height);
      // Film titling comes in as a quiet caption below the postcard, and clears
      // for the close look into the window.
      const opacity =
        1 - cubic01((t - 0.49) / 0.16) + cubic01((t - 0.82) / 0.13);
      g.save();
      g.scale(width / 720, height / 1280);
      g.globalAlpha = Math.min(1, opacity) * 0.95;
      g.fillStyle = '#f5ebd9';
      g.font = '20px Georgia,serif';
      g.fillText('P A P E R   S T R E E T', 48, 990);
      let size = 66;
      do {
        g.font = '500 ' + size + 'px "Songti SC","Noto Serif CJK SC",serif';
        size -= 2;
      } while (g.measureText(title).width > 624 && size > 20);
      g.fillText(title, 45, 1075, 625);
      g.fillStyle = '#dd9674';
      g.fillRect(48, 1110, 53, 3);
      g.restore();
    },
  };
}
export async function makeFilm(art, title, progress = () => {}) {
  const w = 720,
    h = 1280,
    bitrate = 6_000_000;
  if (
    !(await canEncodeVideo('avc', {
      width: w,
      height: h,
      bitrate,
      frameRate: FPS,
    }))
  ) {
    throw new Error(
      '当前浏览器无法编码 H.264。请用最新版 Chrome 或 Edge，或使用项目的本地逐帧渲染命令。',
    );
  }
  const film = filmCanvas(art, title, w, h);
  const target = new BufferTarget(),
    out = new Output({
      format: new Mp4OutputFormat({ fastStart: 'in-memory' }),
      target,
    });
  const source = new CanvasSource(film.canvas, {
    codec: 'avc',
    bitrate,
    keyFrameInterval: 1,
  });
  try {
    out.addVideoTrack(source, { frameRate: FPS });
    await out.start();
    for (let i = 0; i < FRAME_COUNT; i++) {
      film.render(i / (FRAME_COUNT - 1));
      await source.add(i / FPS, 1 / FPS);
      if (i % 5 === 0) {
        progress((i + 1) / FRAME_COUNT);
        await new Promise((r) => setTimeout(r, 0));
      }
    }
    await out.finalize();
    progress(1);
    return new Blob([target.buffer], { type: 'video/mp4' });
  } catch (e) {
    await out.cancel().catch(() => {});
    throw e;
  } finally {
    film.dispose();
  }
}
