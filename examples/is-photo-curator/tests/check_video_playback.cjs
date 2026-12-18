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
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const dialog = page.locator('.video-dialog[open]');
    const player = dialog.locator('video:not(.video-dissolve)');
    const rows = page.locator('.video-row');
    const first = rows.nth(0);
    const other = rows.nth(1);
    const cover = row => row.locator('.video-preview-screen');
    const pick = (parent, id) => parent.locator(`.video-discovery-pick[data-discovery-id="${id}"]`);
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
      assert.equal(await player.evaluate(v => v.muted), muted);
    };
    const post = async (action, trigger) => {
      const [response] = await Promise.all([
        page.waitForResponse(r => r.url() === base + 'video/' + action && r.request().method() === 'POST'),
        trigger(),
      ]);
      assert.ok(response.ok(), action + ' returned ' + response.status());
      await response.finished();
    };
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
    // On a narrow viewport the pointer can land over a player tooltip.
    // The first Escape belongs to that layer while the player stays open.
    const tooltip = page.locator('#pc-help[role="tooltip"]');
    if (await tooltip.isVisible()) {
      await page.keyboard.press('Escape');
      await tooltip.waitFor({state:'hidden'});
      assert(await dialog.isVisible());
    }
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'hidden'});
    await page.goto(base + '?next=1&events=1');
    await page.getByRole('link', {name:'原版选片台'}).waitFor();
    assert.match(await page.title(), /事件整理 Beta/);

    if (process.argv.includes('--smart')) {
      assert.deepEqual(errors, []);
      process.stdout.write('{}\n');
      return;
    }
    await page.goto(base + '?next=1&video=1');
    await first.waitFor();
    for (const row of [first, other]) {
      assert.match(await cover(row).getAttribute('aria-label'), /^智能速览 /);
      assert.match(await cover(row).getAttribute('data-tip'), /原速播放/);
      assert.equal(await cover(row).locator('.video-preview-play svg').count(), 1);
      assert.equal(await row.locator('.video-discovery-pick:visible').count(), 0);
    }
    await checkWidth();
    await first.locator('.video-pick-basis summary').click();
    assert.match(await first.locator('.video-pick-basis').innerText(), /故事结尾/);
    await first.locator('.video-pick-basis summary').click();

    const mode = dialog.locator('.video-play-mode');
    const speed = dialog.locator('.video-speed');
    const active = (from, to, rate) => page.waitForFunction(([from, to, rate]) => {
      const v = document.querySelector('.video-dialog[open] video:not(.video-dissolve)');
      return v && !v.paused && !v.seeking && v.playbackRate === rate &&
        v.currentTime >= from && v.currentTime < to;
    }, [from, to, rate], {polling:30});
    await cover(other).press('Space');
    await active(0, 14, 8);
    await checkMute(false);
    await mode.selectOption('full');
    await active(0, 14, 1);
    await button('静音').click();
    await checkMute(true);
    await mode.selectOption('skim');
    await speed.selectOption('2');
    await active(0, 14, 2);
    await checkMute(true);
    await button('开启声音').click();
    await close(other);

    // Track fades on the outgoing decoder or its still-frame fallback.
    await page.evaluate(() => {
      window.fades = [];
      const animate = Element.prototype.animate;
      Element.prototype.animate = function(...args) {
        const effect = animate.apply(this, args);
        if (this.matches('.video-stage .video-dissolve')) {
          const bounds = this.getBoundingClientRect();
          const stage = this.parentElement.getBoundingClientRect();
          const covers = ['x','y','width','height'].every(k => Math.abs(bounds[k] - stage[k]) < 1);
          window.fades.push([effect.effect.getTiming().duration, covers]);
        }
        return effect;
      };
    });
    for (const reducedMotion of ['no-preference', 'reduce']) {
      await page.emulateMedia({reducedMotion});
      await cover(first).click();
      assert.equal(await mode.inputValue(), 'skim');
      await checkMute(false);
      await mode.selectOption('only');
      await active(1.5, 3.5, 1);
      assert.match(await dialog.locator('.video-mode').innerText(), /精选连播 · 1\/2/);
      assert.match(await pick(dialog, 'D1').innerText(), /小球滚过桌面/);
      assert.match(await pick(dialog, 'D2').innerText(), /两个人转头对视/);
      await checkWidth();
      await active(9, 12, 1);
      assert.match(await dialog.locator('.video-mode').innerText(), /精选连播 · 2\/2/);
      await checkMute(false);
      await page.waitForFunction(() => {
        const v = document.querySelector('.video-dialog[open] video:not(.video-dissolve)');
        return v.paused && Math.abs(v.currentTime - 12) < .15;
      });
      assert.deepEqual(await page.evaluate(() => window.fades), [[180, true]]);
      await close(first);
    }
    await page.emulateMedia({reducedMotion:'no-preference'});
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
    assert.equal(await form.getByLabel('反馈对象').inputValue(), 'discovery:D1');
    assert.equal(await form.locator('.fp-range').innerText(), '00:01.500 – 00:03.500');
    assert.match(await form.locator('.fb-prior').innerText(), /小球滚过桌面/);
    await cancel();
    await page.keyboard.press('Escape');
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

    const editFirst = dialog.locator('.video-edit-pick').first();
    const editSecond = dialog.locator('.video-edit-pick').nth(1);
    // Select the second range while loading. An explicit jump must not be
    // mistaken for accelerated playback having skipped the first pick.
    await cover(first).evaluate(cover => {
      cover.addEventListener('click', () => {
        const modal = document.querySelector('.video-dialog[open]');
        modal.querySelectorAll('.video-edit-pick')[1].click();
      }, {once:true});
    });
    await cover(first).click();
    await active(9, 12, 1);
    await checkTrim(9, 12);
    await editFirst.press('Enter');
    await active(1.5, 3.5, 1);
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
    await active(1.6, 4, 1);
    const editedEnd = await seconds('end');
    assert(editedEnd > 4 && editedEnd < 6, 'unexpected drag end ' + editedEnd);

    await checkTrim(1.6, editedEnd);
    await close(first);
    assert.equal(await first.locator('.video-edit-pick').count(), 0);
    await page.goto(base + '?video=1');
    await first.locator('.video-expand').waitFor();
    await page.goto(base + '?next=1&video=1');
    await page.reload();
    await cover(first).click();
    await editFirst.press('Enter');
    await checkTrim(1.6, editedEnd);
    await editSecond.press('Enter');
    await checkTrim(9, 12);
    await close(first);

    // Export both ranges through the mixed workbench's explicit collection action.
    await page.goto(base + '?next=1&library=1');
    const clips = page.locator('.lib-item .lib-check[aria-label^="选择素材 one "]');
    await clips.first().waitFor({state:'attached'});
    assert.equal(await clips.count(), 2);
    const save = page.locator('.lib-export');
    assert(await save.isDisabled());
    for (const box of await clips.all()) await box.check();
    await save.click();
    await page.locator('.lib-storage').filter({hasText:'已导出 2 项到 精选集'}).waitFor({timeout:30000});
    await page.goto(base + '?next=1&video=1');
    await cover(first).click();
    await editFirst.press('Enter');
    await checkTrim(1.6, editedEnd);
    await post('trim', () => button('恢复推荐').click());
    await button('恢复推荐').waitFor({state:'hidden'});
    await checkTrim(1.5, 3.5);
    await close(first);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({exportSeconds:[editedEnd - 1.6, 3]}));
  } finally {
    await browser.close();
  }
}
check().catch(error => { console.error(error.stack); process.exitCode = 1; });
