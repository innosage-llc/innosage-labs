#!/usr/bin/env node
// PC-13. Keep the shipped renderer, polling interval, server, media and lock.
// Only the disposable Hero's two atomic progress snapshots are controlled.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { withHero } = require('./test_v2_ui_promises.cjs');

const now = () => Date.now() / 1000;
const row = (label, done, total, status = 'running') => ({ label, done, total, status });
const pulse = '.ac-message .ac-pulse i';
const lens = '.ac-art .ac-lens';
const prints = '.ac-art .ac-pair, .ac-art .ac-print';

async function acquire(runtime) {
  const worker = spawn('python3', ['-B', '-c', [
    'import sys',
    'from platform_io import Path, file_lock',
    'with file_lock(Path("curation.lock")):',
    '    print("ready", flush=True)',
    '    sys.stdin.read()',
  ].join('\n')], { cwd: runtime, stdio: ['pipe', 'pipe', 'inherit'] });
  const exit = once(worker, 'exit');
  assert.equal(await Promise.race([once(worker.stdout, 'data').then(([s]) => s.toString().trim()), exit]), 'ready');
  return async () => { worker.stdin.end(); await exit; };
}

// Sample rendered positions of the named, painted elements. Text/clock
// changes, background dots and merely declaring a keyframe cannot pass.
async function motion(page, selectors, ms = 1600, moving = true) {
  const ranges = await page.evaluate(async ({ selectors, ms, moving }) => {
    const start = performance.now(), samples = selectors.map(() => []);
    do {
      selectors.forEach((selector, i) => {
        const nodes = [...document.querySelectorAll(selector)];
        const coords = [];
        for (const node of nodes) {
          const r = node.getBoundingClientRect();
          if (moving) {
            if (!node.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ||
                r.width < 3 || r.height < 3 || r.bottom <= 0 || r.right <= 0 ||
                r.top >= innerHeight || r.left >= innerWidth) throw Error('Invisible action ' + selector);
            if (node.closest('.ac-pulse') && document.elementFromPoint(r.x + r.width/2, r.y + r.height/2) !== node)
              throw Error('Obscured activity marker');
          }
          coords.push(r.x, r.y, r.width, r.height);
        }
        if (!coords.length) throw Error('Missing action ' + selector);
        samples[i].push(coords);
      });
      await new Promise(resolve => setTimeout(resolve, 85));
    } while (performance.now() < start + ms);
    return samples.map(frames => Math.max(...frames[0].map((_, j) => {
      const values = frames.map(frame => frame[j]);
      return Math.max(...values) - Math.min(...values);
    })));
  }, { selectors, ms, moving });
  for (const [i, range] of ranges.entries()) {
    assert.ok(moving ? range > 1.5 : range < .1,
      selectors[i] + (moving ? ' stopped' : ' still moving') + ' (range ' + range.toFixed(2) + 'px)');
  }
}

async function still(page) {
  await motion(page, ['.ac-art .ac-body', '.ac-art .ac-eyes', lens, prints, '.ac-art .ac-sheet'], 600, false);
  assert.equal(await page.locator('.ac-stage').evaluate(stage =>
    stage.getAnimations({ subtree: true }).filter(a => a.playState === 'running').length), 0);
}

async function checkMotion({ browser, info, captureDir }) {
  const runtime = info.runtime;
  const save = (name, state) => {
    const file = path.join(runtime, name + '.json');
    fs.writeFileSync(file + '.next', JSON.stringify(state));
    fs.renameSync(file + '.next', file);
  };
  const read = name => JSON.parse(fs.readFileSync(path.join(runtime, name + '.json')));
  const { run } = read('curation-progress');
  const url = new URL('?curating=' + run, info.url).href;
  const catalog = await (await fetch(new URL('event-activity?run=' + run, url))).json();
  const items = catalog.groups.flatMap(g => g.items);
  const photos = items.filter(i => !i.video && i.poster).slice(0, 2).map(i => i.id);
  const id = items.find(i => i.video && i.poster).id;
  assert.equal(photos.length, 2);
  const main = {
    run, folder: '阳光公园', scope: 'all', desk: 'unified', audio: true,
    status: 'preparing', pipeline: 'current', started: now() - 200, updated: now() - 125,
    counts: { photos: 2, videos: 18 }, timing: { active: 'preview/general', since: now() - 125,
      totals: { 'scan/general': 25, 'photos/inspect': 50 } },
    rows: { scan: row('检查素材', 20, 20, 'ready'), preview: row('视频预览', 0, 18),
      photos: row('AI 选照片', 2, 2), videos: row('AI 选视频', 0, 18, 'waiting') },
  };
  const media = (done, extra = {}) => save('media-warm', {
    generation: 'current', updated: now(), status: 'running',
    rows: { preview: row('视频预览', done, 18) }, ...extra,
  });
  const clip = { id, stage: 'play', number: 16, duration: 4, position: 1, length: 4,
    frames: [0, 1], times: [0, 1], changed: now() };
  const errors = [];
  const open = async width => {
    const page = await browser.newPage({ viewport: { width, height: 930 }, locale: 'zh-CN' });
    page.setDefaultTimeout(6000);
    page.on('pageerror', e => errors.push(e.message));
    return page;
  };
  const desk = await open(1200), phone = await open(390);
  let phoneState, polls = 0, offline = false;
  // Concurrent independent foreground on the same catalog.
  await phone.route('**/curation-progress?*', route => {
    polls++;
    return offline ? route.fulfill({ status: 503 }) : route.fulfill({ json: { ...phoneState, now: now() } });
  });
  const photo = (step, focus) => ({
    ...main, counts: { photos: 2, videos: 0 }, pipeline: undefined, status: 'review', review_contact: now(), working: photos,
    claim: { requirement: 'photos' }, photo: { step, focus },
    rows: { photos: row('AI 选照片', 0, 2) },
    timing: { ...main.timing, active: 'photos/' + step },
  });
  const see = (page, selector, text) => page.locator(selector).filter({ hasText: text }).first().waitFor();
  const action = (page, text) => see(page, '.ac-message', text);
  const count = n => see(desk, '.ac-counter', '视频预览 ' + n + ' / 18');
  let release = await acquire(runtime);
  try {
    save('curation-progress', main);
    media(14);
    phoneState = photo('scene', photos);
    await Promise.all([desk.goto(url), phone.goto(url)]);
    await count(14);
    await action(phone, '核对场景');
    await phone.locator('.ac-pair img').evaluate(img => img.decode());
    const before = await desk.locator('.ac-counter').innerText();
    await Promise.all([motion(desk, [pulse, lens]), motion(phone, [pulse])]);
    await desk.waitForTimeout(6600);
    assert.ok(polls >= 6, 'expected real polls');
    assert.equal(await desk.locator('.ac-counter').innerText(), before);
    assert.equal(await desk.locator('.ac-video').isVisible(), false);
    assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth), 390);
    await motion(phone, [prints], 3200);
    assert.equal(await desk.locator('.ac-stage.holding').count(), 0, 'fresh mixed media held');
    await Promise.all([motion(desk, [pulse, lens]), motion(phone, [pulse])]);
    console.log('14/18 and 390px two-photo scene still active after 8s');
    const inspect = (selector, page = desk) => page.locator(selector).innerText();
    const state = async () => (await (await fetch(new URL('curation-progress?run=' + run, url))).json());
    const frame = async (n, key = id) => (await fetch(new URL('event-frame/' + key + '/' + n, url))).status;
    const step = '.pc-prepare.pc-active .pc-now strong';
    await see(desk, step, '视频预览 · 14 / 18');
    await action(desk, '正在生成视频预览');
    assert.deepEqual(await desk.locator('.ac-buddy progress').evaluate(p => [p.value, p.max]), [14, 18]);
    assert.equal(await desk.locator('.ac-report').isVisible(), true);
    assert.ok(!(await inspect('#timing')).includes('还需约'));
    assert.ok(!(await inspect('#pc-batch')).includes('同步'));
    if (captureDir) {
      fs.mkdirSync(captureDir, { recursive: true });
      await phone.locator('.ac-buddy').screenshot({ path: path.join(captureDir, 'scene-390.png') });
      for (let i = 0; i < 30; i++) {
        await desk.locator('.ac-buddy').screenshot({ path: path.join(captureDir, 'held-' + i + '.png') });
        await desk.waitForTimeout(70);
      }
    }
    const status = '.ac-message[role=status]';
    const detail = () => ({ clip: { ...clip, changed: now() }, inspecting: id });
    media(15, detail());
    await count(15);
    await see(desk, status, '正在生成播放预览');
    await see(desk, step, '生成播放副本 · 第 16 条视频');
    await desk.waitForFunction(() => [...document.querySelectorAll('.ac-ribbon img')]
      .filter(i => i.naturalWidth && !i.hidden).length === 2);
    assert.equal(await frame(0), 200);
    assert.equal(await frame(2), 404, 'unreported slot');
    assert.equal(await frame(0, photos[0]), 404, 'different item');
    const clock = await inspect('.ac-clock');
    assert.match(clock, /25%/);
    await motion(desk, [pulse, lens]);
    assert.equal(await inspect('.ac-clock'), clock);
    assert.equal(await desk.locator('.ac-stage').evaluate(e => e.style.getPropertyValue('--seek')), '25%');
    if (captureDir) await desk.locator('.ac-buddy').screenshot({ path: path.join(captureDir, 'playing.png') });
    media(16);
    await count(16);
    await motion(desk, [pulse, lens]);
    assert.equal(await desk.locator('.ac-video').isVisible(), false);
    assert.equal(await frame(0), 404);
    const sound = { rows: { preview: row('视频预览', 18, 18, 'ready'),
      sound: row('原声与画面线索', 3, 18) }, part: { name: 'videos', until: now() + 41 } };
    media(18, sound);
    await see(desk, status, '画面和原声');
    await see(desk, step, '画面与声音线索 · 3 / 18');
    await motion(desk, [pulse, '.ac-wave i:first-child']);
    assert.match(await inspect('#timing'), /视频分析还需约/);
    assert.deepEqual((await state()).timing, main.timing);
    assert.equal((await state()).updated, main.updated);
    assert.deepEqual(read('curation-progress'), main);
    save('curation-progress', { ...main, audio: false });
    await see(desk, status, '分析视频画面');
    await see(desk, step, '画面线索 · 3 / 18');
    assert.doesNotMatch(await inspect('.ac-buddy'), /原声|声音|对白/);
    await motion(desk, [pulse, lens]);
    console.log('Real mixed handoff, frames, sound and visual-only passed');

    media(16, { ...detail(), generation: 'old' });
    await action(desk, '等待本机准备');
    await still(desk);
    assert.equal(await frame(0), 404);
    assert.equal((await state()).media_updated, null);
    media(16, { updated: now() - 121 });
    await count(16);
    await still(desk);
    media(16);
    await action(desk, '正在生成视频预览');
    await motion(desk, [pulse, lens]);
    media(16, { ...detail(), clip: { ...clip, changed: now() - 31 } });
    await see(desk, '.ac-warning', '等待视频进度更新');
    await still(desk);
    media(16, detail());
    await see(desk, '.ac-banner strong', '正在准备预览与线索');
    await motion(desk, [pulse, lens]);
    await release();
    release = null;
    await see(desk, '.ac-banner strong', '本地准备已中断');
    await still(desk);
    assert.equal(await frame(0), 404);
    assert.equal(await desk.locator('#pc-copy').isVisible(), true);
    console.log('Mismatched generation, 120s report timeout, clip timeout, recovery and lock loss passed');

    // Foreground review owns the clock and subject even with fresh background results.
    save('curation-progress', { ...photo('inspect', photos.slice(0, 1)), pipeline: main.pipeline });
    await action(desk, '正在查看照片');
    assert.equal(await desk.locator('.ac-video').isVisible(), false);
    assert.equal(await frame(0), 404);
    await desk.waitForTimeout(3200);
    await motion(desk, [pulse, '.ac-art .ac-print'], 3200);
    save('curation-progress', { ...photo('inspect', []), review_contact: now() - 121, pipeline: main.pipeline });
    await see(desk, '.ac-banner strong', '等待 AI 更新进度');
    await still(desk);
    assert.equal(await desk.locator('.ac-video').isVisible(), false);
    console.log('Background work cannot impersonate foreground review');
    const send = async (s, text) => {
      phoneState = s;
      await phone.waitForResponse(r => r.url().includes('/curation-progress?'));
      await action(phone, text);
    };
    const pause = phone.locator('.ac-pause');
    await pause.click();
    await still(phone);
    await phone.emulateMedia({ reducedMotion: 'reduce' });
    await phone.emulateMedia({ reducedMotion: 'no-preference' });
    await still(phone); // manual pause survives preference changes
    await pause.click();
    await motion(phone, [pulse, prints], 2900);
    await phone.emulateMedia({ reducedMotion: 'reduce' });
    await see(phone, '.ac-pause', '已减少动态效果');
    await still(phone);
    await send(photo('compare', photos), '比较相似照片');
    await see(phone, status, '本批 2 张');
    assert.match(await inspect('.ac-counter', phone), /0 \/ 2/);
    await still(phone);
    await phone.reload();
    await action(phone, '比较相似照片');
    await still(phone);
    await phone.emulateMedia({ reducedMotion: 'no-preference' });
    await see(phone, '.ac-pause', '暂停动效');
    await motion(phone, [pulse, prints], 3300);
    const dialog = phone.locator('.ac-modal');
    const openDialog = async () => {
      await phone.locator('.ac-card').first().evaluate(b => b.click());
      await dialog.waitFor();
    };
    await openDialog();
    await still(phone);
    await dialog.locator('.ac-bar button').click();
    await motion(phone, [pulse, prints], 3300);
    await send(photo('inspect', []), '正在查看照片');
    await phone.waitForTimeout(3500);
    await motion(phone, [pulse, '.ac-sheet'], 3100);
    console.log('Motion toggle, reduced motion at load and live, dialog and sheet passed');

    const prepare = (phase, label, override = {}) => ({
      ...main, pipeline: undefined, updated: now(), rows: { [phase]: row(label, 2, 18) },
      timing: { ...main.timing, active: phase + '/general' }, ...override,
    });
    for (const [s, text, gesture] of [
      [prepare('scan', '检查素材'), '读取文件夹'],
      [prepare('poster', '生成封面'), '生成视频封面'],
      [prepare('prepare', '准备分析', { rows: {} }), '准备分析'],
      [prepare('sound', '原声与画面线索', { counts: { videos: 2, photos: 16 } }), '分析实况照片', '.ac-wave i:first-child'],
      [prepare('events', '事件分组', { status: 'review', begun: true }), '整理事件分组'],
      [prepare('checking', '核验结果', { status: 'checking' }), '核对结果'],
    ]) {
      await send({ ...s, updated: now() }, text);
      await motion(phone, [pulse, gesture || lens], 1850);
    }
    // A stage by itself authorizes neither sample images nor a playhead.
    for (const [stage, label] of Object.entries({
      check: '核对视频文件', probe: '读取视频信息', scene: '检测镜头变化', frames: '提取关键画面',
      skim: '生成动态速览', play: '生成播放预览', verify: '核验播放副本', reuse: '复用已有预览',
      display: '更新胶片画面', visual: '检查画面内容', moments: '寻找精彩片段', compare: '比较候选片段',
      checked: '已核对视频预览', context: '核对视频线索', speech: '识别视频对白', ambient: '分析环境声音',
    })) {
      const cue = ['context', 'speech', 'ambient'].includes(stage);
      const s = prepare(cue ? 'sound' : 'preview', cue ? '原声与画面线索' : '视频预览');
      s.timing.active = (cue ? 'sound/' : 'preview/') + stage;
      const sample = { id, stage, number: 3, changed: now(), part: 1, parts: 3, picture: 1, pictures: 3 };
      await send({ ...s, inspecting: id, clip: sample }, label);
      assert.equal(await phone.locator('.ac-needle').isVisible(), false);
      assert.equal(await phone.locator('.ac-ribbon img').count(), 0);
      await motion(phone, [pulse], 850);
    }
    console.log('All local clip stages passed without invented seek or frames');
    const review = prepare('videos', 'AI 选视频', { status: 'review', working: [id],
      claim: { requirement: 'video' }, clip: { ...clip, stage: 'review', position: null, changed: now(), frames: [] } });
    await send(review, '综合复核视频');
    await motion(phone, [pulse, lens], 3100);
    assert.equal(await phone.locator('.ac-needle').isVisible(), false);
    const checks = { ...photo('inspect', []), working: [], claim: { requirement: 'finish' },
      photo_checks: { groups: 1, groups_done: 0, edges: 0, edges_done: 0 } };
    await send(checks, '核对相似照片');
    await motion(phone, [pulse, lens]);
    await send({ ...checks, photo_checks: { ...checks.photo_checks, groups_done: 1 } }, '等待提交');
    await still(phone);
    await send({ ...photo('inspect', []), working: [], claim: null }, '等待 AI 开始复核');
    await still(phone);
    const local = prepare('preview', '视频预览');
    await send(local, '生成视频预览');
    offline = true;
    await action(phone, '等待连接');
    await still(phone);
    offline = false;
    await action(phone, '生成视频预览');
    await motion(phone, [pulse, lens]);
    await send({ ...local, ...detail(), clip: { ...clip, stage: 'failed', position: null, frames: [] } }, '预览生成失败');
    await still(phone);
    for (const status of ['paused', 'blocked']) {
      await send({ ...local, status, timing: { ...main.timing, active: status } }, '保留进度');
      await still(phone);
    }
    await send({ ...local, updated: now() }, '生成视频预览');
    await motion(phone, [pulse, lens]);
    await openDialog();
    save('curation-progress', { ...local, status: 'ready' });
    await send({ ...local, status: 'ready' }, '筛选完成');
    await still(phone);
    await see(phone, '.ac-hint', '准备完成');
    await dialog.locator('.ac-bar button').click();
    await phone.waitForURL('**?tab=curate*');
    console.log('Preparation, review, checks, reconnect, failure, pause and completion passed');
  } finally {
    if (release) await release();
  }
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ promise: 'PC-13', status: 'passed' }));
}

withHero(checkMotion).catch(err => {
  console.error(err.stack || err);
  process.exitCode = 1;
});
