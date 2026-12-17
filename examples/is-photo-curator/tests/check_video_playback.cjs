// Run via check_video_playback.py, never against a personal workspace.
const { chromium, webkit } = require('playwright');
const assert = require('node:assert/strict');
const base = require('node:fs').readFileSync(0, 'utf8').trim();
const engine = process.argv[2];

async function check() {
  assert.equal(new URL(base).hostname, '127.0.0.1');
  const browser = engine === 'chrome' ? await chromium.launch({channel:'chrome'}) : await webkit.launch();
  try {
    const page = await browser.newPage({viewport:engine === 'chrome'
      ? {width:1280, height:820} : {width:390, height:840}});
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const dialog = page.locator('.video-dialog[open]');
    const rows = page.locator('.video-row');
    const first = rows.nth(0);
    const other = rows.nth(1);
    const cover = row => row.locator('.video-preview-screen');
    const pick = (parent, id) => parent.locator(`.video-discovery-pick[data-discovery-id="${id}"]`);
    const checkIcon = async (control, action) => {
      await control.locator('svg[aria-hidden="true"]').waitFor();
      assert.equal((await control.innerText()).trim(), '');
      assert.ok(await control.getAttribute('aria-label'));
      assert.ok(await control.getAttribute('title'));
      assert.equal(await control.locator('svg').evaluate(svg => svg.parentElement.dataset.icon), action);
    };
    const checkCover = async (row, label) => {
      await checkIcon(cover(row), 'play');
      assert.match(await cover(row).getAttribute('aria-label'), label);
      assert.equal(await row.locator('.video-preview-play svg').count(), 1);
      assert.equal(await row.locator('.video-expand, .video-highlight-marker, .video-play-selection, .video-segments').count(), 0);
      assert.equal(await row.locator('.video-sound-pick:visible, .video-annotation-targets button:visible, .video-discovery-pick svg').count(), 0);
      assert.equal(await row.locator('.video-discovery-pick:visible').count(), 0);
      assert.doesNotMatch(await row.innerText(), /代表片段|精选连播|连播精选|▶/);
    };
    const button = name => dialog.getByRole('button', {name, exact:true});
    const checkWidth = async () => {
      const overflow = await page.evaluate(() => [
        document.documentElement, ...document.querySelectorAll('.video-dialog[open], .video-row'),
      ].filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className || el.tagName));
      assert.deepEqual(overflow, []);
    };
    const checkMute = async muted => {
      const name = muted ? '开启声音' : '静音';
      const mute = dialog.locator(`.video-mute[aria-label="${name}"]`);
      await mute.locator('svg[aria-hidden="true"]').waitFor();
      assert.equal((await mute.innerText()).trim(), '');
      assert.equal(await dialog.locator('video').evaluate(v => v.muted), muted);
    };
    const post = async (action, trigger) => {
      const [response] = await Promise.all([
        page.waitForResponse(r => r.url() === base + 'video/' + action && r.request().method() === 'POST'),
        trigger(),
      ]);
      assert.ok(response.ok(), action + ' returned ' + response.status());
      await response.finished();
    };
    // WebKit may throttle requestAnimationFrame while an off-screen cover
    // gains keyboard focus. Check the media clock inside the same 0.5 s window.
    const expectStart = async (start, muted = true) => {
      await page.waitForFunction(at => {
        const video = document.querySelector('.video-dialog[open] video');
        return video && !video.paused && !video.seeking && video.playbackRate === 1 &&
          video.currentTime > at && video.currentTime - at < .5;
      }, start, {polling:25});
      assert.equal(await dialog.locator('video').count(), 1);
      assert.equal(await dialog.locator('video').evaluate(video => video.muted), muted);
    };
    const play = async (marker, muted = true) => {
      const start = Number(await marker.getAttribute('data-at'));
      const end = Number(await marker.getAttribute('data-end'));
      assert(end > start);
      await marker.click();
      await expectStart(start, muted);
      return end;
    };
    const expectStop = end => page.waitForFunction(at => {
      const v = document.querySelector('.video-dialog video');
      return v.paused && Math.abs(v.currentTime - at) < .15;
    }, end);
    const close = async row => {
      await button('关闭').click();
      await row.locator('.video-timeline').waitFor();
      assert.equal(await page.locator('video:not(.video-skim)').count(), 0);
    };
    // Both entry points share the same server and durable choices. No player
    // bundle should be fetched just to open the photo side.
    const loaded = [];
    page.on('request', request => {
      if (/\/(video-review|next-video)\.js$/.test(request.url())) loaded.push(request.url().split('/').pop());
    });
    const photoNav = page.locator('header .mixed-links').getByRole('link', {name: '视频 Beta', exact: true});
    await page.goto(base);
    await photoNav.waitFor();
    assert.equal(await photoNav.getAttribute('href'), new URL(base).pathname + '?video=1');
    assert.deepEqual(loaded, []);
    await photoNav.click();
    await first.locator('.video-expand').waitFor();
    assert.deepEqual(loaded, ['video-review.js']);
    assert.equal(await first.locator('.video-pick-basis').count(), 0);
    await page.goto(base + '?next=1');
    await photoNav.waitFor();
    assert.match(await page.title(), /照片与视频工作台 Beta/);
    assert.deepEqual(loaded, ['video-review.js']);
    await photoNav.click();
    await first.waitFor();
    assert.equal(page.url(), base + '?next=1&video=1');
    assert.deepEqual(loaded, ['video-review.js', 'next-video.js']);
    assert.equal(await page.locator('header .video-links a').first().getAttribute('href'), new URL(base).pathname + '?next=1');
    if (process.argv.includes('--smart')) {
      await page.evaluate(() => {
        const observed = document.body.dataset;
        // Subscribe before opening the player. Headless WebKit can throttle
        // animation frames independently of the media clock.
        document.addEventListener('timeupdate', ({target:video}) => {
          if (!video.matches?.('.video-dialog[open] video') || video.paused || video.muted) return;
          if (video.playbackRate === 8 && video.currentTime > 0 && video.currentTime < 1.5) {
            observed.testFastPlayback = 'true';
          }
          if (video.playbackRate === 1 && video.currentTime >= 1.5 && video.currentTime < 3.5) {
            observed.testFirstHighlight = 'true';
          }
        }, true);
      });
      await cover(first).click();
      await page.waitForFunction(() => document.body.dataset.testFastPlayback === 'true'
        && document.body.dataset.testFirstHighlight === 'true', null, {polling: 50});
      await page.keyboard.press('Escape');
      await dialog.waitFor({state:'hidden'});
      await page.goto(base + '?next=1&events=1');
      await page.getByRole('link', {name:'原版选片台'}).waitFor();
      assert.match(await page.title(), /事件整理 Beta/);
      assert.deepEqual(errors, []);
      process.stdout.write('{}\n');
      return;
    }
    await checkCover(first, /^连播精选/);
    await checkCover(other, /^播放高光/);
    // DOM order alone doesn't prove that the notes are beside the filmstrip.
    const originalViewport = page.viewportSize();
    const details = first.locator('.video-meta .video-pick-basis');
    for (const width of [1280, 892, 720]) {
      await page.setViewportSize({width, height:820});
      for (const expanded of [false, true]) {
        if (expanded) await details.locator('summary').click();
        const media = await first.locator('.video-media').boundingBox();
        const notes = await details.boundingBox();
        assert.ok(notes.x >= media.x + media.width, 'details should stay on the right at ' + width);
        if (!expanded) assert.ok((await first.boundingBox()).height < 260, 'compact card at ' + width);
        await checkWidth();
      }
      await details.locator('summary').click();
    }
    await page.setViewportSize(originalViewport);
    assert.equal(await rows.count(), 2);
    assert.equal(await page.locator('.video-retention.is-copy').count(), 0);

    // The second copy has a verified highlight without a discovery entry.
    const standalone = other.locator('.video-discovery-pick.is-highlight:not([data-discovery-id])');
    assert.equal(await other.locator('.video-discovery-pick').count(), 1);
    assert.equal(await other.locator('.video-highlight-range').count(), 1);
    assert.equal(await standalone.locator('.video-pick-star').textContent(), '★');
    const start = Number(await standalone.getAttribute('data-at'));
    const end = Number(await standalone.getAttribute('data-end'));
    await cover(other).press('Space');
    await expectStart(start);
    await checkIcon(button('暂停'), 'pause');
    assert.equal(await dialog.locator('.video-phase').count(), 3);
    await expectStop(end);
    await checkIcon(button('播放'), 'play');
    await button('重播片段').click();
    await expectStart(start);
    await button('暂停').click();
    await checkIcon(button('播放'), 'play');
    await button('全片播放').click();
    await expectStart(0);
    await close(other);
    await cover(other).click();
    await expectStart(start);
    await play(dialog.locator('.video-discovery-pick.is-highlight'));
    await page.keyboard.press('Escape');
    await other.locator('.video-timeline').waitFor();
    const frame = first.locator('.video-frame').first();
    const at = Number(await frame.getAttribute('data-at'));
    await frame.click();
    await expectStart(at);
    await button('重播精选').waitFor();
    await close(first);

    assert.equal(await first.locator('.video-discovery-pick').count(), 2);
    assert.equal(await first.locator('.video-highlight-range').count(), 2);
    assert.deepEqual(await first.locator('.video-pick-index').allTextContents(), ['01', '02']);
    assert.doesNotMatch(await first.innerText(), /视觉|叙事|按原码率估计|故事结尾|小球滚过桌面|两个人转头对视/);
    assert.match(await first.locator('.video-meta .video-retention').innerText(), /原片 .*→ 精选 5 秒/);
    await first.locator('summary').filter({hasText:'查看详情'}).click();
    const explanation = await first.locator('.video-pick-basis').innerText();
    for (const label of ['叙事', '故事结尾', '按原码率估计']) assert.ok(explanation.includes(label), label);
    await page.getByRole('button', {name:'精选保留 · 1', exact:true}).click();
    assert.equal(await rows.count(), 1);
    await checkWidth();
    const waitForPick = id => page.waitForFunction(id => {
      const v = document.querySelector('.video-dialog[open] video');
      const current = document.querySelector('.video-dialog .video-discovery-pick[aria-current=true]');
      return current?.dataset.discoveryId === id && v && !v.paused && v.muted && v.playbackRate === 1 &&
        v.currentTime >= Number(current.dataset.at) && v.currentTime < Number(current.dataset.end);
    }, id);
    // Count transitions without relying on the browser polling during a short animation.
    await page.emulateMedia({reducedMotion:'no-preference'});
    await page.evaluate(() => {
      window.dissolves = [];
      window.fadeChecks = [];
      window.transitionBounds = [];
      const rect = el => {
        const {x,y,width,height} = el.getBoundingClientRect();
        return [x,y,width,height];
      };
      new MutationObserver(records => {
        for (const record of records) for (const frame of record.addedNodes) {
          if (!frame.matches?.('canvas.video-dissolve')) continue;
          window.dissolves.push([frame.width, frame.height]);
          const player = frame.parentElement.querySelector('video');
          window.transitionBounds.push([rect(frame.parentElement), rect(player), rect(frame)]);
          const watchFade = () => {
            if (!frame.isConnected) return;
            const [fade] = frame.getAnimations();
            if (!fade) return requestAnimationFrame(watchFade);
            const effect = fade.effect;
            const opacity = effect.getKeyframes().map(key => Number(key.opacity));
            fade.finished.then(() => window.fadeChecks.push([effect.getTiming().duration, ...opacity]));
          };
          watchFade();
        }
      }).observe(document.querySelector('.video-dialog'), {childList:true, subtree:true});
    });
    await cover(first).click();
    await waitForPick('D1');
    assert.match(await dialog.locator('.video-mode').innerText(), /精选连播\s*·\s*1\s*\/\s*2/);
    assert.match(await pick(dialog, 'D1').innerText(), /小球滚过桌面/);
    assert.match(await pick(dialog, 'D2').innerText(), /两个人转头对视/);
    await checkWidth();
    await waitForPick('D2');
    assert.match(await dialog.locator('.video-mode').innerText(), /精选连播\s*·\s*2\s*\/\s*2/);
    await expectStop(12);
    const transitions = await page.evaluate(() => window.dissolves);
    assert.equal(transitions.length, 1);
    const [[stage, player, overlay]] = await page.evaluate(() => window.transitionBounds);
    for (const box of [player, overlay]) {
      assert.ok(box.every((n, i) => Math.abs(n - stage[i]) < 1), 'transition must cover only the video stage');
    }
    assert.deepEqual(await page.evaluate(() => window.fadeChecks), [[220, 1, 0]]);
    assert(transitions[0].every(side => side > 0 && side <= 1080));
    assert.equal(await dialog.locator('canvas.video-dissolve').count(), 0);
    await page.emulateMedia({reducedMotion:'reduce'});
    await button('重播精选').click();
    await waitForPick('D1');
    await waitForPick('D2');
    await dialog.locator('canvas.video-dissolve').waitFor({state:'detached'});
    // Reduced motion still masks the seek, with no animated fade.
    assert.equal(await page.evaluate(() => window.dissolves.length), 2);
    assert.equal(await page.evaluate(() => window.fadeChecks.length), 1);
    await page.emulateMedia({reducedMotion:'no-preference'});
    await button('全片播放').click();
    await expectStart(0);
    await button('重播精选').click();
    await waitForPick('D1');
    await expectStop(await play(pick(dialog, 'D1')));
    await close(first);
    await page.getByRole('button', {name:/日常发现/}).click();
    assert.equal(await rows.count(), 1);
    await cover(first).click();
    await waitForPick('D1');
    await expectStop(await play(pick(dialog, 'D1')));
    await play(pick(dialog, 'D2'));
    const sound = dialog.locator('.video-sound-pick');
    assert.match(await sound.innerText(), /声音亮点/);
    const listen = async () => {
      await sound.click();
      await expectStart(5, false);
    };
    await checkMute(true);
    await listen();
    await expectStop(9);
    await checkMute(true);
    await listen();
    await play(pick(dialog, 'D1'));
    await checkMute(true);
    await button('开启声音').click();
    await checkMute(false);
    await listen();
    await play(pick(dialog, 'D2'), false);
    await checkMute(false);
    await button('静音').click();
    await checkMute(true);
    await close(first);
    await page.getByRole('button', {name:'全部', exact:true}).click();
    await other.locator('.video-timeline').waitFor();

    // On this disposable pair only, confirm the duplicate advice follows the retained copy.
    await other.getByRole('checkbox').uncheck();
    await other.locator('.video-retention.is-copy').waitFor();
    await first.getByRole('checkbox').uncheck();
    await other.locator('.video-retention.is-review').waitFor();
    assert.equal(await page.locator('.video-retention.is-copy').count(), 0);
    await first.getByRole('checkbox').check();
    await other.locator('.video-retention.is-copy').waitFor();
    await other.getByRole('checkbox').check();
    await other.locator('.video-retention.is-copy').waitFor({state:'detached'});

    await page.keyboard.press('c');
    await pick(first, 'D1').waitFor();
    await checkWidth();
    const form = page.locator('.fb-dialog[open]');
    const cancel = async () => {
      await form.getByRole('button', {name:'取消', exact:true}).click();
      await form.waitFor({state:'hidden'});
    };
    for (const field of ['representative', 'highlight']) {
      await other.locator('.video-annotation-targets .is-' + field).click();
      await form.waitFor();
      assert.equal(await dialog.count(), 0);
      assert.equal(await form.getByLabel('反馈对象').inputValue(), field);
      await cancel();
    }
    await pick(first, 'D1').click();
    await form.waitFor();
    assert.equal(await dialog.count(), 0);
    assert.equal(await form.locator('.fp-range').innerText(), '00:01.500 – 00:03.500');
    assert.match(await form.locator('.fb-prior').innerText(), /小球滚过桌面/);
    for (const name of ['漏选了', '调整区间']) {
      await form.getByRole('button', {name, exact:true}).click();
      assert.equal(await form.getByLabel('反馈对象').inputValue(), 'discovery:D1');
    }
    await cancel();
    await first.locator('.video-annotation-targets .video-sound-pick').click();
    await form.waitFor();
    assert.equal(await dialog.count(), 0);
    assert.equal(await form.locator('.fp-range').innerText(), '00:05.000 – 00:09.000');
    await form.getByRole('button', {name:'调整区间', exact:true}).click();
    assert.equal(await form.getByLabel('反馈对象').inputValue(), 'media');
    await cancel();

    assert.equal(await page.evaluate(() => window.dissolves.length), 2);
    await page.keyboard.press('Escape');
    await pick(first, 'D1').waitFor({state:'hidden'});

    // Edit one excerpt on the disposable original, then reopen it from disk.
    const trim = side => dialog.locator('.video-timeline .video-trim-' + side + '[role="slider"]');
    const seconds = async side => Number(await trim(side).getAttribute('aria-valuenow'));
    const checkTrim = async (from, to) => {
      for (const [side, value] of [['start', from], ['end', to]]) {
        const handle = trim(side);
        await handle.waitFor();
        assert(await handle.evaluate(el => el.tabIndex >= 0));
        assert.equal(await seconds(side), value);
      }
    };
    await cover(first).click();
    await waitForPick('D1');
    const editFirst = button('调整第 1 段精选');
    const editSecond = button('调整第 2 段精选');
    const writes = [];
    const observeWrites = request => { if (request.method() === 'POST') writes.push(request.method()); };
    page.on('request', observeWrites);
    const pausedAt = at => page.waitForFunction(at => {
      const v = document.querySelector('.video-dialog[open] video');
      return v.paused && !v.seeking && Math.abs(v.currentTime - at) < .1;
    }, at, {timeout:3500});
    // Click the painted bar itself, while the first pick is still playing.
    const bar = await dialog.locator('.video-highlight-range').nth(1).boundingBox();
    await page.mouse.click(bar.x + bar.width / 2, bar.y + bar.height / 2);
    await pausedAt(9);
    assert.equal(await editSecond.getAttribute('aria-pressed'), 'true');
    await checkTrim(9, 12);
    await editFirst.press('Enter');
    await pausedAt(1.5);
    await checkTrim(1.5, 3.5);
    const ruler = await dialog.locator('.video-ruler-track').boundingBox();
    await page.mouse.click(ruler.x + ruler.width / 2, ruler.y + ruler.height / 2);
    await expectStart(7);
    assert.equal(await trim('start').isVisible(), false);
    await editFirst.click();
    await pausedAt(1.5);
    page.off('request', observeWrites);
    assert.deepEqual(writes, []);
    await checkTrim(1.5, 3.5);
    await post('trim', () => trim('start').press('ArrowRight'));
    await checkTrim(1.6, 3.5);
    await button('恢复推荐').waitFor();
    if (await button('暂停').isVisible()) await button('暂停').click();
    await checkWidth();
    await trim('end').scrollIntoViewIfNeeded();
    const handle = await trim('end').boundingBox();
    const film = await dialog.locator('.video-film').boundingBox();
    const x = handle.x + handle.width / 2;
    const y = handle.y + handle.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    // Move by one tenth of the 14 s timeline at both viewport sizes.
    await page.mouse.move(x + film.width / 10, y, {steps:5});
    await post('trim', () => page.mouse.up());
    await expectStart(1.6);
    const editedEnd = await seconds('end');
    assert(editedEnd > 4 && editedEnd < 6, 'unexpected drag end ' + editedEnd);
    await expectStop(editedEnd);
    await close(first);
    assert.equal(await first.locator('.video-edit-pick').count(), 0);
    await page.goto(base + '?video=1');
    await first.locator('.video-expand').waitFor();
    await page.goto(base + '?next=1&video=1');
    await page.reload();
    await cover(first).click();
    await expectStart(1.6);
    await button('暂停').click();
    await checkTrim(1.6, editedEnd);
    await editSecond.click();
    await checkTrim(9, 12);
    await editFirst.click();
    await checkTrim(1.6, editedEnd);
    await post('export', () => button('保存精选').click());
    await checkWidth();
    await post('trim', () => button('恢复推荐').click());
    await button('恢复推荐').waitFor({state:'hidden'});
    await checkTrim(1.5, 3.5);
    await close(first);

    // Only this final synthetic GET is varied. Keep the server's review and choices intact.
    let sample;
    await page.route(base + 'video-state', async route => {
      const response = await route.fetch();
      const state = await response.json();
      const [plain, selected] = state.items;
      sample = plain.segments.representative;
      delete plain.discovery;
      selected.discovery = {key:selected.segment_plan.key, picks:[{
        id:'D1', kind:'emotion', at:start, end, reason:'两人对视', use:'对视的一刻',
      }]};
      await route.fulfill({response, json:state});
    }, {times:1});
    await page.reload();
    await checkCover(first, /^快速预览/);
    await checkCover(other, /^播放精选/);
    assert.equal(await other.locator('.video-highlight-range').count(), 1);
    assert.equal(await other.locator('.video-discovery-pick').count(), 1);
    assert.equal(await other.locator('.video-discovery-pick.is-highlight[data-discovery-id="D1"]').count(), 1);
    assert.equal(await pick(other, 'D1').locator('.video-pick-star').textContent(), '★');
    await cover(first).click();
    await expectStart(sample.at);
    await expectStop(sample.end);
    await close(first);
    await cover(other).click();
    await expectStart(start);
    assert.equal(await dialog.locator('.video-phase').count(), 3);
    await expectStop(end);
    await close(other);
    assert.deepEqual(errors, []);
    // D2 remains the unedited three seconds from 9 to 12.
    console.log(JSON.stringify({exportSeconds:editedEnd - 1.6 + 3}));
  } finally {
    await browser.close();
  }
}
check().catch(error => { console.error(error.stack); process.exitCode = 1; });
