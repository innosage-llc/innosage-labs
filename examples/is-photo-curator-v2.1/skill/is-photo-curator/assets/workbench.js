(() => {
  'use strict';

  const base = location.pathname;
  const main = document.querySelector('#app');
  const footer = document.querySelector('#wb-footer');
  const toastEl = document.querySelector('#wb-toast');
  const libCountEl = document.querySelector('#wb-lib-count');
  const audioBtn = document.querySelector('#wb-audio-btn');
  const tabButtons = [...document.querySelectorAll('.wb-tab[data-tab]')];

  // ── State ──
  let model = null;
  let modelVersion = 0;
  let busy = false;
  let updatingPreviews = false;
  let toastTimer = null;
  let lightboxState = null;

  const ui = {
    tab: 'curate',        // 'curate' | 'library'
    group: 'events',      // 'events' | 'duplicates' | 'time'
    media: 'all',         // 'all' | 'photos' | 'videos' | 'other'
    status: 'all',        // 'all' | 'keep' | 'discard' | 'hold'
    eventKey: null,       // single event detail key or null
    focusLib: null,       // focus event key when opening library
    focusItem: null,      // item id handed off from live analysis preview
    search: '',
    similarOnly: false,   // inside single event detail
    smart: new Set(),     // 'live_sound' | 'video_highlight' | 'needs_review' | 'modified' | 'unavailable'
    collapsed: new Set(), // collapsed event section keys in auto-expanded mode
  };

  // ── DOM & Format Helpers ──
  const el = (tag, cls = '', text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const btn = (label, cls, onClick) => {
    const b = el('button', cls, label);
    b.type = 'button';
    b.addEventListener('click', (e) => {
      try {
        const res = onClick(e);
        if (res && typeof res.catch === 'function') {
          res.catch((err) => showToast(err?.message || '操作未保存，请刷新重试。'));
        }
      } catch (err) {
        showToast(err?.message || '操作未保存，请刷新重试。');
      }
    });
    return b;
  };
  const editBtn = (...args) => {
    const control = btn(...args);
    control.dataset.folderWrite = '';
    return control;
  };
  const fmtBytes = (bytes) => {
    const n = Number(bytes) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1024 ** 2) return (n / 1024).toFixed(0) + ' KB';
    if (n < 1024 ** 3) return (n / 1024 ** 2).toFixed(1) + ' MB';
    return (n / 1024 ** 3).toFixed(2) + ' GB';
  };
  const fmtDay = (day) => {
    if (!day || day === '时间待确认') return '时间待确认';
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
    return m ? `${m[1]}年${Number(m[2])}月${Number(m[3])}日` : day;
  };
  const basename = (p) => (p || '').split(/[\\/]/).pop() || '';
  const norm = (s) => String(s || '').toLocaleLowerCase().replace(/\s+/g, '');

  function showToast(text, actions = []) {
    clearTimeout(toastTimer);
    toastEl.replaceChildren(el('span', '', text));
    for (const [label, fn] of actions) {
      toastEl.append(btn(label, '', () => {
        toastEl.hidden = true;
        fn();
      }));
    }
    toastEl.hidden = false;
    toastTimer = setTimeout(() => { toastEl.hidden = true; }, 6500);
  }

  // ── URL Routing ──
  function readUrl() {
    const q = new URLSearchParams(location.search);
    ui.tab = q.get('tab') === 'library' ? 'library' : 'curate';
    if (ui.tab === 'library') {
      ui.focusLib = q.get('focus') || null;
      return;
    }
    ui.group = ['events', 'duplicates', 'time'].includes(q.get('group')) ? q.get('group') : 'events';
    ui.media = ['all', 'photos', 'videos', 'other'].includes(q.get('media')) ? q.get('media') : 'all';
    ui.status = ['all', 'keep', 'discard', 'hold'].includes(q.get('status')) ? q.get('status') : 'all';
    ui.eventKey = q.get('event') || null;
    ui.focusLib = null;
    ui.focusItem = q.get('focus') || null;
  }

  function writeUrl(push = false) {
    const q = new URLSearchParams();
    q.set('tab', ui.tab);
    if (ui.tab === 'curate') {
      if (ui.eventKey) {
        q.set('event', ui.eventKey);
      } else if (ui.group !== 'events') {
        q.set('group', ui.group);
      }
      if (ui.media !== 'all') q.set('media', ui.media);
      if (ui.status !== 'all') q.set('status', ui.status);
    } else if (ui.focusLib) {
      q.set('focus', ui.focusLib);
    }
    const next = base + '?' + q.toString();
    if (next !== location.pathname + location.search) {
      if (push) history.pushState(null, '', next);
      else history.replaceState(null, '', next);
    }
  }

  // ── API Helper ──
  async function postJson(endpoint, payload = {}) {
    if (locked() && endpoint !== 'open_folder') throw Error('正在分析声音，本文件夹暂时只读。');
    if (busy) return null;
    busy = true;
    try {
      const res = await fetch(base + endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: endpoint === 'audio-fill' ? AbortSignal.timeout(10000) : undefined,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw Object.assign(Error(data.error || '操作未保存，请刷新重试。'), {rejected:true});
      return data;
    } finally {
      busy = false;
    }
  }

  // ── Media Status Helpers ──
  function photoStatus(item) {
    if (item.user_hold) return 'hold';
    return item.selection === false ? 'discard' : 'keep';
  }

  function videoStatus(v) {
    if (!v) return 'hold';
    if (v.preview_unavailable) return 'hold';
    const eff = v.selection || v.visual_review?.recommendation || v.recommendation || 'review';
    if (eff === 'keep') return 'keep';
    if (eff === 'discard') return 'discard';
    return 'hold';
  }

  function itemMaps() {
    const photos = new Map();
    const allItems = new Map();
    const videos = new Map();
    for (const item of model?.items || []) {
      allItems.set(item.id, item);
      if (item.kind === 'photo') photos.set(item.id, item);
    }
    const screenSet = new Set(model?.extras?.screen || []);
    for (const v of model?.video?.items || []) {
      videos.set(v.id, v);
    }
    // Include unprepared independent videos so they remain visible under 视频 & Event Detail
    for (const item of model?.items || []) {
      if (item.kind === 'video' && !item.paired_id && !screenSet.has(item.id) && !videos.has(item.id)) {
        videos.set(item.id, {
          id: item.id, path: item.path, name: basename(item.path),
          size: item.size || 0, recorded_at: item.recorded_at || item.display_time || '',
          unprepared: true, reason: item.reason || '尚未准备视频预览',
        });
      }
    }
    const groupedPhotoIds = new Set();
    for (const g of model?.duplicates?.photo_groups || []) {
      for (const id of g.ids) groupedPhotoIds.add(id);
    }
    const itemToEvent = new Map(), itemToScene = new Map();
    for (const ev of model?.events || []) {
      for (const sc of ev.scenes || []) {
        for (const id of sc.ids || []) {
          itemToEvent.set(id, ev);
          itemToScene.set(id, sc);
        }
      }
    }
    return { photos, allItems, videos, groupedPhotoIds, itemToEvent, itemToScene };
  }

  function activeLivePair(item, allItemsMap) {
    if (!item || item.kind !== 'photo' || !item.paired_id) return null;
    const map = allItemsMap || new Map((model?.items || []).map(x => [x.id, x]));
    const v = map.get(item.paired_id);
    return (v && v.kind === 'live_attachment' && v.paired_id === item.id) ? v : null;
  }

  function liveSuggestion(item, pool) {
    const pick = item.live_suggestion;
    return pick && activeLivePair(item, pool)?.sha256 === pick.motion ? pick : null;
  }

  // Previewing a frame never changes the saved choice or the pair retention mode.
  async function momentPanel(panel, item, stage, focusSuggestion, resetZoom, saved, cache) {
    const id = item.id;
    const original = photoThumbUrl(item);
    const heading = el('div', 'wb-moment-row');
    const status = el('span', '', '正在读取实况帧…');
    status.setAttribute('role', 'status');
    heading.append(el('strong', '', '最佳瞬间'), status);
    panel.append(heading);
    const save = async (frame, motion) => {
      if (busy || !panel.isConnected) return;
      stage.querySelector('video')?.pause();
      status.textContent = '正在保存…';
      try {
        const response = await postJson('live_still', {id, frame, motion});
        if (!response?.saved) throw Error('保存失败，请重试。');
        await load(true);
        if (panel.isConnected) saved();
      } catch (err) { status.textContent = err.message; }
    };
    if (item.live_still) heading.append(editBtn('恢复原图', 'wb-btn wb-btn-sm', () => save(null)));
    if (!activeLivePair(item)) {
      status.textContent = '动态附件已移除，仅可恢复原图。';
      return;
    }
    const request = async payload => {
      const r = await fetch(base + 'live_moments', {method:'POST',
        headers:{'Content-Type':'application/json'}, body:JSON.stringify({id,...payload})});
      if (!r.ok) throw Error('无法读取实况帧，请关闭后重试。');
      return r;
    };
    const key = activeLivePair(item).sha256;
    const data = cache.get(key) || await (await request({})).json();
    if (cache.size >= 4) cache.delete(cache.keys().next().value);
    cache.set(data.motion, data);
    if (!panel.isConnected) return;
    const {indices, times, motion, size} = data;
    const suggestion = liveSuggestion(item)?.motion === motion && indices.includes(item.live_suggestion.frame)
      ? item.live_suggestion : null;
    const chosen = item.live_still?.motion === motion ? item.live_still.frame : null;
    const video = stage.querySelector('video');
    const previewCache = new Map();
    const slider = el('input');
    slider.type = 'range';
    slider.min = 0;
    slider.max = times.length - 1;
    slider.setAttribute('aria-label', '逐帧选择静图');
    let preview = el('img', 'wb-moment-preview');
    preview.alt = '待选静图';
    preview.hidden = true;
    const still = el('img', 'wb-moment-preview');
    still.alt = '当前封面';
    if (original) still.src = original;
    still.hidden = true;
    stage.append(preview, still);
    const strip = el('div', 'wb-moment-strip');
    const controls = el('div', 'wb-moment-row');
    let frame = chosen ?? 0, timer, comparing = false, loaded = -1, working = false;
    let picking = false, generation = 0;
    const transport = btn('▶ 播放', 'wb-btn wb-btn-sm', () => {
      if (!video?.isConnected) return;
      if (!video.paused) {
        video.pause();
      } else {
        if (video.ended || frame === times.length - 1) video.currentTime = 0;
        else if (picking && video.readyState) video.currentTime = times[frame]/1000;
        video.play().catch(() => { status.textContent = '请点击画面播放'; });
      }
    });
    transport.hidden = !video;

    const apply = editBtn('设为静图', 'wb-btn wb-btn-primary', () => {
      if (frame === loaded && picking && !comparing) return save(frame, motion);
    });
    const compare = btn('对比封面', 'wb-btn wb-btn-sm', () => {
      resetZoom();
      showCover(!comparing);
    });
    function showCover(on) {
      comparing = on;
      compare.textContent = on ? '查看候选帧' : '对比封面';
      compare.setAttribute('aria-pressed', String(on));
      compare.disabled = !original || !picking || loaded !== frame;
      preview.hidden = on || !picking || loaded !== frame;
      still.hidden = !on;
      apply.disabled = on || !picking || loaded !== frame;
    }
    showCover(false);
    const time = i => (times[i]/1000).toFixed(3) + ' 秒';
    async function decode() {
      if (working || !panel.isConnected || !picking || loaded === frame) return;
      const i = frame, ticket = generation;
      working = true;
      try {
        let blob = previewCache.get(i);
        if (!blob) {
          blob = await (await request({frame:i, motion})).blob();
          if (previewCache.size >= 10) previewCache.delete(previewCache.keys().next().value);
          previewCache.set(i, blob);
        }
        if (ticket !== generation || !panel.isConnected) return;
        const url = URL.createObjectURL(blob);
        // Decode offstage so a slow or superseded request never flashes the cover.
        const next = el('img', 'wb-moment-preview');
        next.alt = preview.alt;
        next.onclick = preview.onclick;
        try {
          next.src = url;
          await next.decode();
        } finally { URL.revokeObjectURL(url); }
        if (ticket === generation && panel.isConnected) {
          preview.replaceWith(next);
          preview = next;
          loaded = i;
          showCover(false);
          status.textContent = time(i) + ' · 第 ' + (i+1) + ' / ' + times.length + ' 帧';
        }
      } catch (err) {
        if (ticket === generation) status.textContent = '画面读取失败，请重新选帧';
      } finally {
        working = false;
        if (ticket !== generation && picking && loaded !== frame) decode();
      }
    }
    function position(i) {
      frame = Math.max(0, Math.min(times.length - 1, i));
      slider.value = frame;
      const label = time(frame) + ' · 第 ' + (frame+1) + ' / ' + times.length + ' 帧';
      slider.setAttribute('aria-valuetext', label);
      status.setAttribute('aria-live', picking ? 'polite' : 'off');
      status.textContent = label;
      const closest = indices.reduce((a,b) => Math.abs(b-frame) < Math.abs(a-frame) ? b : a);
      for (const chip of strip.children) chip.setAttribute('aria-pressed', String(+chip.dataset.frame === closest));
    }
    function currentFrame() {
      const ms = video.currentTime * 1000;
      let i = 0;
      while (i+1 < times.length && times[i+1] <= ms + .5) i++;
      return i;
    }
    function select(i, scrubbing = false) {
      if (!panel.isConnected) return;
      resetZoom();
      stage.classList.add('has-frame');
      picking = true;
      generation++;
      position(i);
      panel.dataset.seek = times[frame]/1000;
      if (video?.isConnected) {
        video.pause();
        stage.querySelector('.wb-lb-status')?.setAttribute('hidden', '');
        transport.textContent = frame === times.length - 1 ? '↻ 重播' : '▶ 播放';
      }
      clearTimeout(timer);
      if (loaded === frame) return showCover(false);
      // Keep the last visible image in place until the requested frame is ready.
      apply.disabled = compare.disabled = true;
      status.textContent = '正在读取第 ' + (frame + 1) + ' 帧…';
      if (scrubbing) timer = setTimeout(decode, 100);
      else decode();
    }
    function follow() {
      if (!panel.isConnected || picking || video.paused) return;
      const i = currentFrame();
      if (i !== frame) position(i);
      requestAnimationFrame(follow);
    }
    function playing() {
      if (!panel.isConnected) return;
      picking = false;
      stage.classList.remove('has-frame');
      generation++;
      clearTimeout(timer);
      loaded = -1;
      showCover(false);
      transport.textContent = 'Ⅱ 暂停';
      position(currentFrame());
      follow();
    }
    if (video) {
      video.controls = false;
      video.addEventListener('click', () => transport.click());
      preview.onclick = () => transport.click();
      video.addEventListener('play', playing);
      video.addEventListener('pause', () => {
        if (panel.isConnected && video.paused && !video.ended && !picking && !video.error) select(currentFrame());
      });
      video.addEventListener('error', () => { transport.hidden = true; });
    }
    slider.oninput = () => select(+slider.value, true);
    // Drag anywhere along the strip for fine control. Tapping still selects the pictured sample.
    let dragStart;
    strip.onpointerdown = event => {
      if (!event.isPrimary || event.button !== 0) return;
      dragStart = event.clientX;
    };
    strip.onpointermove = event => {
      if (dragStart == null || !event.buttons || !event.isPrimary) return;
      if (!strip.hasPointerCapture(event.pointerId)) {
        if (Math.abs(event.clientX - dragStart) < 4) return;
        strip.setPointerCapture(event.pointerId);
      }
      const rect = strip.getBoundingClientRect();
      const index = Math.round((event.clientX - rect.left) / rect.width * (times.length - 1));
      if (frame !== index) select(index, true);
    };
    strip.onpointerup = strip.onpointercancel = strip.onlostpointercapture = () => { dragStart = null; };
    indices.forEach((i,k) => {
      const chip = btn(suggestion?.frame === i ? '★' : '', '', () => select(i));
      chip.dataset.frame = i;
      chip.title = time(i);
      chip.setAttribute('aria-label', '查看 ' + time(i));
      chip.style.backgroundImage = 'url(data:image/jpeg;base64,' + data.strip + ')';
      chip.style.backgroundSize = indices.length*100 + '% auto';
      chip.style.backgroundPosition = (100*k/Math.max(1,indices.length-1)) + '% center';
      strip.append(chip);
    });
    controls.append(transport, btn('‹ 前一帧','wb-btn wb-btn-sm',()=>select(frame-1)),
      btn('后一帧 ›','wb-btn wb-btn-sm',()=>select(frame+1)),compare,apply);
    const quality = ['实况帧 ' + size.join(' × ')];
    if (data.original.length) {
      quality.unshift('原图 ' + data.original.join(' × '));
      if (size[0]*size[1] < data.original[0]*data.original[1]) quality.push('实况帧分辨率较低');
    } else quality.push('原图分辨率未知');
    apply.disabled = true;
    panel.append(strip, slider, controls);
    if (suggestion) panel.append(btn('★ AI 推荐 ' + time(suggestion.frame) + ' · ' + suggestion.reason,
      'wb-moment-suggestion', () => select(suggestion.frame)));
    const meta = el('small','wb-moment-quality',quality.join(' · '));
    meta.title = '导出时生成 JPEG，完整实况另含原始照片和动态。';
    heading.append(meta);
    if (focusSuggestion && suggestion) select(suggestion.frame);
    else if (video && !video.paused) playing();
    else if (video && !video.ended && video.readyState) select(currentFrame());
    else {
      position(frame);
      if (chosen == null) {
        for (const chip of strip.children) chip.setAttribute('aria-pressed', 'false');
        slider.setAttribute('aria-valuetext', '原始照片');
      }
      status.textContent = chosen == null ? '原始照片 · 拖动选帧' : '已选 ' + time(chosen);
    }
  }

  function photoThumbUrl(item) {
    if (item?.live_still) return base + 'live-still/' + item.live_still.digest;
    if (!item || !item.preview || item.live_cover_source === 'unavailable') return '';
    const ver = item.live_cover_version;
    return base + 'preview/' + item.id + (ver ? ('?cover=' + encodeURIComponent(ver)) : '');
  }

  function matchesSmartAndSearch(item, isVideo, maps) {
    const q = norm(ui.search);
    if (q) {
      const ev = maps.itemToEvent.get(item.id);
      const hay = norm([
        basename(item.path || item.name),
        item.reason,
        item.visual_review?.reason,
        item.visual_review?.event,
        item.live_sound_advice,
        ev?.title,
        maps.sceneMatches?.has(ev) ? '' : ev?.summary,
        maps.itemToScene.get(item.id)?.title,
      ].join(' '));
      if (!hay.includes(q) && !(isVideo && !item.unprepared && window.eventVideo?.matchesSearch(item))) return false;
    }
    if (ui.smart.size === 0) return true;
    for (const flag of ui.smart) {
      if (flag.startsWith('sound_')) {
        const key = flag.slice(6);
        const s = item.sound;
        if (!s || !(key === 'reviewed' ? s.any && !s.pending : s[key])) return false;
      } else if (flag === 'live_all') {
        if (isVideo || !activeLivePair(item, maps.allItems)) return false;
      } else if (flag === 'live_suggested') {
        if (isVideo || !liveSuggestion(item,maps.allItems)) return false;
      } else if (flag === 'live_changed') {
        if (isVideo || !item.live_still) return false;
      } else if (flag === 'live_sound') {
        if (isVideo || !activeLivePair(item, maps.allItems) || !(item.live_sound_advice || item.live_sound_keep)) return false;
      } else if (flag === 'video_highlight') {
        if (!isVideo) return false;
        const hasPick = (item.discovery?.picks?.length > 0) || item.segments?.highlight?.source === 'visual';
        if (!hasPick) return false;
      } else if (flag === 'needs_review') {
        const st = isVideo ? videoStatus(item) : photoStatus(item);
        const inDup = !isVideo && maps.groupedPhotoIds.has(item.id);
        if (st !== 'hold' && !inDup) return false;
      } else if (flag === 'modified') {
        const mod = isVideo ? Boolean(item.selection) : Boolean(item.user_modified || item.user_hold);
        if (!mod) return false;
      } else if (flag === 'unavailable') {
        const bad = isVideo ? Boolean(item.preview_unavailable || !item.analysis) : Boolean(item.analysis_unavailable || item.error);
        if (!bad) return false;
      }
    }
    return true;
  }

  function matchesStatus(st) {
    return ui.status === 'all' || ui.status === st;
  }

  // ── Header Sync ──
  function syncHeader() {
    for (const b of tabButtons) {
      const active = b.dataset.tab === ui.tab;
      if (active) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    }
    if (model) {
      const libCount = model.counts?.library_count ?? model.counts?.keep ?? 0;
      libCountEl.textContent = model.scan_issue ? '—' : String(libCount);
      const audio = model.audio || {};
      audioBtn.disabled = !model.audio;
      audioBtn.classList.toggle('is-ready', !!audio.ready);
      audioBtn.querySelector('.wb-audio-label').textContent = '声音能力';
      document.title = (ui.tab === 'library' ? '精选素材库' : (model.folder || '选片台')) + ' · InnoSage';
    }
  }

  // ── Sticky Footer (Curate Tab Only) ──
  function renderFooter() {
    if (!model || model.scan_issue || ui.tab !== 'curate' || model.status === 'scanning' || model.status === 'not_started') {
      footer.hidden = true;
      return;
    }
    footer.hidden = false;
    const c = model.counts || {};
    const cl = model.cleanup || {};
    const discardCount = cl.discard_primary_count ?? c.discard ?? 0;
    const discardBytes = cl.discard_bytes ?? 0;
    const libCount = c.library_count ?? c.keep ?? 0;

    const inner = el('div', 'wb-footer-inner');
    const summary = el('div', 'wb-footer-summary');
    if (locked()) {
      summary.append(el('strong', '', '已保留 ' + (c.keep ?? 0) + ' 项 · 原件未移动'),
        el('span', '', '可以继续浏览精选素材库，恢复编辑后即可清理、导出和成片。'));
    } else if (ui.status === 'discard') {
      summary.append(
        el('strong', '', `共 ${discardCount} 项待淘汰（约 ${fmtBytes(discardBytes)}） · 原件未移动`),
        el('span', '', '随时可切换单张保留/淘汰状态，保留的原件永远留在原位。')
      );
    } else {
      summary.append(
        el('strong', '', `已保留 ${c.keep ?? 0} 项 · 精选素材库已随时可用`),
        el('span', '', '原件留在原位，无需先标记完成即可导出精选集或一键成片。')
      );
    }

    const actions = el('div', 'wb-footer-actions');
    const cleanLabel = discardCount > 0
      ? `清理 ${discardCount} 项淘汰素材…`
      : '清理淘汰素材…';
    const cleanBtn = editBtn(cleanLabel, 'wb-btn', () => openCleanupModal());
    if (discardCount === 0 && (cl.screenshot_count || 0) + (cl.screen_video_count || 0) === 0) {
      cleanBtn.disabled = true;
      cleanBtn.title = '当前没有待淘汰或待整理的素材';
    }
    if (model.v1_guard) {
      cleanBtn.disabled = true;
      cleanBtn.title = model.v1_guard;
    }

    const libBtn = btn(`前往精选素材库 (${libCount}) →`, 'wb-btn wb-btn-primary', () => switchTab('library'));
    actions.append(cleanBtn, libBtn);
    inner.append(summary, actions);
    footer.replaceChildren(inner);
  }

  // ── Audio Capability Discovery Modal ──
  function openAudioModal(resultsOnly = false) {
    resultsOnly = resultsOnly === true;
    let audio = model?.audio;
    if (!audio || document.querySelector('.wb-audio-dialog')) return;
    const sound = window.soundPanel;
    const dlg = el('dialog', 'wb-dialog wb-audio-dialog');
    dlg.setAttribute('aria-label', resultsOnly ? '声音线索' : '声音能力');
    const head = el('div', 'wb-dlg-head');
    const title = el('h2');
    title.setAttribute('aria-live', 'polite');
    const close = btn('×', 'wb-dlg-close', () => dlg.close());
    close.setAttribute('aria-label', '关闭');
    head.append(title, close);
    const body = el('div', 'wb-dlg-body');
    const intro = el('div', 'wb-audio-group');
    const demo = sound.example(el, btn, base + 'sound-example.wav');
    intro.id = 'wb-sound-example';
    intro.append(el('h3', '', '搜一句话，跳回那一刻'),
      el('p', '', '在视频里找对白，也能用笑声、掌声判断哪些实况值得留原声。'), demo.figure);
    const actions = el('div', 'wb-audio-actions');
    const findings = el('div', 'wb-audio-findings');
    const hint = el('p', 'wb-sound-hint');
    const message = el('div', 'wb-sound-hint');
    message.setAttribute('role', 'status');
    const details = el('details', 'wb-audio-group');
    const summary = el('summary');
    const config = el('div');
    const prompt = el('textarea');
    prompt.readOnly = true;
    prompt.rows = 5;
    prompt.setAttribute('aria-label', '发给 Codex 的完整指令');
    const report = el('details', 'wb-audio-group');
    const folder = el('section', 'wb-audio-folder');
    const label = el('label');
    const toggle = el('input');
    toggle.type = 'checkbox';
    toggle.setAttribute('role', 'switch');
    toggle.setAttribute('aria-describedby', 'wb-sound-privacy');
    label.append('本文件夹声音分析', toggle);
    const privacy = el('p', '', '本机分析。开启后，AI 复核可读取对白、字幕和声音标签。');
    privacy.id = 'wb-sound-privacy';
    folder.append(label, privacy);
    let checking = false, saving = false, changed = false, timer, version = 0;
    const recheck = btn('重新检查', 'wb-btn wb-btn-sm', () => check('manual'));
    details.addEventListener('toggle', () => {
      if (details.open && document.activeElement !== prompt) {
        details.scrollIntoView({block:'nearest'});
      }
    });
    let reviewPrompt = false;
    const copy = async (part) => {
      if (locked() && (part === 'review' || reviewPrompt)) return;
      if (part !== 'current') reviewPrompt = part === 'review';
      if (part === 'review') {
        prompt.value = '请用 is-photo-curator v2 为当前选片台文件夹执行「增量声音复核」。' +
          '按照 references/video-context.md 的 sound-next 和 sound-submit 流程，只复核待处理的声音证据，' +
          '给出带时间点的理由，保留已有取舍、精选、字幕和静图。完成后报告结果和选片台链接。';
      } else if (part !== 'current') prompt.value = sound.plan(audio).prompt(part);
      try {
        await navigator.clipboard.writeText(prompt.value);
        message.textContent = '已复制。粘贴到 Codex 并发送，返回后会自动检查。';
      } catch {
        details.hidden = false;
        details.open = true;
        prompt.focus();
        prompt.select();
        message.textContent = '请手动复制已选中的指令，粘贴到 Codex 并发送。';
      }
    };
    details.append(summary, config, el('strong', '', '发给 Codex 的完整指令'), prompt,
      btn('复制上方指令', 'wb-btn wb-btn-sm', () => copy('current')),
      el('p', '', '安装不会自动分析素材或更改文件夹设置。关闭分析后仍可回放和搜索已有结果。'),
      recheck);
    if (resultsOnly) {
      details.hidden = true;
      body.append(findings, report, actions, hint, message, details);
      report.open = true;
    } else body.append(intro, actions, hint, message, findings, details, report, folder);
    dlg.append(head, body);
    document.body.append(dlg);

    function browse(filter) {
      dlg.close();
      Object.assign(ui, {tab:'curate', media:'all', eventKey:null, group:'time',
        status:'all', search:'', smart:new Set([filter])});
      writeUrl(true);
      render();
      window.scrollTo(0, 0);
    }
    async function fill() {
      if (saving || starting || locked()) return;
      saving = toggle.disabled = true;
      version++;
      try { await startAudio(dlg); }
      finally { saving = false; if (dlg.open) draw(); }
    }
    function draw() {
      const a = audio;
      const plan = sound.plan(a);
      const waiting = sound.busy(a);
      const pending = a.videos.pending + a.live.pending;
      const results = a.videos.cues + a.live.cues;
      const sum = key => a.videos[key] + a.live[key];
      const awaiting = sum('awaiting');
      const total = a.videos.total + a.live.total;
      const hasReport = results || [a.videos,a.live].some(group => ['speech','ambient'].some(channel =>
        ['ready','silent','no_audio','no_speech','failed','imported'].some(k => group[channel][k])));
      const focus = document.activeElement;
      const inReport = report.contains(focus);
      const restore = actions.contains(focus) || config.contains(focus) || inReport || findings.contains(focus);
      title.textContent = resultsOnly ? '声音线索' : '声音能力' + (plan.status ? ' · ' + plan.status : '');
      toggle.checked = a.enabled;
      const prep = model.video?.preparation;
      toggle.disabled = !!(locked() || starting || saving || model.curating || updatingPreviews ||
        (prep?.active && prep.kind !== 'audio-fill'));
      actions.replaceChildren();
      let primary = false;
      const offer = (text, run, promote = true) => {
        const prominent = promote && !primary;
        actions.append(btn(text, prominent ? 'wb-btn wb-btn-primary' : 'wb-btn wb-btn-sm', run));
        primary ||= prominent;
      };
      hint.textContent = '';
      if (locked()) {
        hint.textContent = uncertain ? '正在确认分析进度，暂时只读。' : '正在分析声音，本文件夹暂时只读。分析结束后自动恢复编辑。';
      } else if (waiting && !resultsOnly) {
        const phases = {installing:'正在安装', verifying:'正在验证'};
        const channel = [a.speech_status, a.ambient_status].map((phase,i) =>
          phases[phase] ? phases[phase] + (i ? '环境声识别' : '对白识别') : '').filter(Boolean);
        if (a.ambient_ready) channel.push('环境声已可用');
        if (a.speech_ready) channel.push('对白已可用');
        actions.append(el('strong', 'wb-sound-progress', channel.join(' · ')));
        hint.textContent = plan.hint;
      } else if (!a.ready && !resultsOnly) {
        offer(plan.copyLabel, () => copy());
        hint.textContent = plan.hint;
      }
      if (!resultsOnly && !refreshing && !waiting && pending && a.enabled && !toggle.disabled) {
        offer('补充声音分析 · ' + pending + ' 项', fill);
        hint.textContent = '保留已有选片和字幕。分析期间可浏览和播放，本文件夹暂时不能编辑。';
      }
      findings.replaceChildren();
      const link = (text, key) => findings.append(btn(text, 'wb-sound-link', () => browse('sound_' + key)));
      if (awaiting && a.enabled && !toggle.disabled && !refreshing && (!pending || sum('failed') || resultsOnly)) {
        offer('复制复核指令', () => copy('review'));
        hint.textContent = '可选 · 让 AI 复核这 ' + awaiting + ' 项。将指令粘贴到 Codex 并发送后才会开始复核，只生成建议。';
      }
      if (results) {
        link('有声音线索 · ' + sum('assets') + ' 项', 'any');
        if (sum('words')) link('对白 / 字幕 ' + sum('words') + ' 句', 'speech');
        if (sum('sounds')) link('环境声 ' + sum('sounds') + ' 条', 'ambient');
        if (awaiting) link('待 AI 复核 ' + awaiting + ' 项', 'pending');
        if (sum('reviewed')) link('AI 已复核 ' + sum('reviewed') + ' 项', 'reviewed');
        if (sum('cited')) link('AI 已引用 ' + sum('cited') + ' 项', 'cited');
      }
      if (sum('failed')) link('查看失败原因 · ' + sum('failed') + ' 项', 'failed');
      if (!locked() && !resultsOnly && a.ready && !actions.children.length) {
        hint.textContent = !total ? '此文件夹暂无视频或实况照片。' : toggle.disabled ? '当前任务结束后可继续。' :
          !a.enabled ? '开启本文件夹声音分析后，可以补充声音线索。' :
          results ? '点击下方结果，回听对应的原声。' : '暂无可补充的声音线索。';
      }
      summary.textContent = (a.device === '本机' ? '本机' : '这台 ' + a.device + ' ') + '的配置与指令';
      const names = {installing:'安装中', verifying:'验证中', failed:'安装或验证失败', ready:'已就绪',
        unverified:'尚未验证', unavailable:'未安装'};
      config.replaceChildren();
      const row = (name, state, description) => {
        const line = el('div', 'wb-sound-row');
        line.append(el('strong','',name), el('span','',state));
        config.append(line);
        if (description) config.append(el('p','',description));
      };
      row('对白识别', names[a.speech_status], a.speech_ready ? a.engine :
        '英语和普通话 · ' + plan.stack + '，完整模型' + plan.size + '，另需运行环境。');
      row('环境声识别', names[a.ambient_status], 'YAMNet · 标记可能的笑声和掌声，方便回听确认。');
      row('视频与音轨读取', a.media_ready ? 'FFmpeg / ffprobe 已就绪' : '缺少 ' + a.missing_media);
      if (!waiting && !a.ready && (plan.status === '尚未验证' || (!a.speech_ready && !a.ambient_ready) || !a.media_ready)) {
        for (const [part, ready] of [['对白识别', a.speech_ready], ['环境声识别', a.ambient_ready]]) {
          if (!ready) config.append(btn('仅复制' + part + '安装指令', 'wb-btn wb-btn-sm', () => copy(part)));
        }
      }
      if (locked() || !a.enabled || !awaiting) reviewPrompt = false;
      if (resultsOnly && !reviewPrompt) details.hidden = true;
      if (!reviewPrompt) prompt.value = plan.prompt();
      report.hidden = !hasReport;
      report.replaceChildren(el('summary', '', results ? '已找到 ' + results + ' 条声音线索' : '查看分析结果'));
      const labels = {ready:'已完成', no_audio:'无音轨', no_speech:'未识别到对白', silent:'静音',
        unavailable:'分析时未配置', failed:'失败', skipped:'已跳过', imported:'已导入字幕', not_run:'未分析'};
      for (const [name, group] of [['视频和录屏',a.videos], ['实况照片',a.live]]) {
        if (!group.total) continue;
        report.append(el('strong', '', name + ' · ' + group.total + ' 项'));
        for (const [channel, counts] of [['对白', group.speech], ['环境声', group.ambient]]) {
          report.append(el('p', '', channel + '　' + Object.entries(counts).map(([k,n]) => (labels[k] || '未知') + ' ' + n).join(' · ')));
        }
      }
      if (a.live.protected || a.live.listen) report.append(el('p', '', '建议保留完整实况 ' + a.live.protected + ' · 建议试听 ' + a.live.listen));
      if (restore) (inReport && !report.hidden ? report.firstChild : summary).focus({preventScroll:true});
    }
    toggle.onchange = async () => {
      saving = toggle.disabled = true;
      version++;
      try {
        const data = await postJson('audio-setting', {enabled:toggle.checked});
        if (!data) throw Error('正在保存，请稍后重试。');
        audio.enabled = data.enabled;
        changed = true;
        syncPass();
        message.textContent = data.enabled ? '' : '已关闭，已有结果保留。';
      } catch (err) { message.textContent = err.message; }
      finally { saving = false; draw(); if (!dlg.open) load(true); }
    };
    async function check(manual = false) {
      if (checking || saving || locked() || refreshing || !dlg.open || document.hidden) return;
      const current = version;
      checking = recheck.disabled = true;
      try {
        const res = await fetch(base + 'audio-status', {cache:'no-store'});
        if (!res.ok) throw Error();
        const fresh = await res.json();
        if (manual || Object.keys(fresh).some(k => fresh[k] !== audio[k])) {
          const data = await fetch(base + 'workbench', {cache:'no-store'});
          if (!data.ok) throw Error();
          const freshModel = await data.json();
          const next = freshModel.audio;
          if (!next || current !== version || !dlg.open || locked() || refreshing) return;
          model = freshModel;
          syncPass();
          audio = next;
          changed = true;
          syncHeader();
          draw();
          message.textContent = manual === 'manual' ? '已重新检查。' : '';
        }
      } catch { message.textContent = '暂时无法检查。请重试，或让 Codex 重新打开选片台。'; }
      finally { checking = recheck.disabled = false; }
    }
    const refresh = () => {
      if (!dlg.open) return;
      version++;
      audio = model.audio;
      draw();
    };
    document.addEventListener('audio-result', refresh);
    const returned = () => check('return');
    window.addEventListener('focus', returned);
    document.addEventListener('visibilitychange', returned);
    dlg.onclose = () => {
      clearInterval(timer);
      document.removeEventListener('audio-result', refresh);
      demo.dispose();
      window.removeEventListener('focus', returned);
      document.removeEventListener('visibilitychange', returned);
      dlg.remove();
      if (changed && !updatingPreviews && !locked() && !refreshing && !starting) load(true);
    };
    draw();
    dlg.showModal();
    check();
    timer = setInterval(() => { if (!audio.ready) check(); }, 4000);
  }

  // ── Non-Locking Cleanup Modal (Penpot Board 05) ──
  function openCleanupModal() {
    if (!model) return;
    if (model.v1_guard) {
      showToast(model.v1_guard);
      return;
    }
    const cl = model.cleanup || {};
    const c = model.counts || {};
    let mode = 'trash';
    let includeTidy = false;

    const dlg = el('dialog', 'wb-dialog');
    dlg.id = 'wb-cleanup-dialog';
    const head = el('div', 'wb-dlg-head');
    head.append(el('h2', '', '清理淘汰素材'), btn('×', 'wb-dlg-close', () => dlg.close()));

    const body = el('div', 'wb-dlg-body');

    // Summary card
    const summary = el('div', 'wb-cleanup-summary');
    const row1 = el('div', 'wb-cs-row');
    row1.append(
      el('span', '', '保留的原件（不移动）'),
      el('span', 'wb-cs-keep', `${cl.kept_photos ?? 0} 张照片 · ${cl.kept_videos ?? 0} 段视频留在原位`)
    );
    const row2 = el('div', 'wb-cs-row');
    row2.append(
      el('span', '', '本次待清理淘汰素材'),
      el('span', 'wb-cs-discard', `${cl.discard_primary_count ?? 0} 项（含附件共 ${cl.discard_file_count ?? 0} 个文件 · 约 ${fmtBytes(cl.discard_bytes)}）`)
    );
    summary.append(row1, row2);
    if ((cl.held_count || 0) + (cl.unverified_count || 0) > 0) {
      const row3 = el('div', 'wb-cs-row');
      row3.append(
        el('span', '', '待复核与待确认素材'),
        el('span', '', `${(cl.held_count || 0) + (cl.unverified_count || 0)} 项保持原位不动`)
      );
      summary.append(row3);
    }
    body.append(summary);

    const protectCount = model.items.filter(p => p.live_still && p.live_mode === 'static' &&
      photoStatus(p) === 'keep' && !p.analysis_unavailable && activeLivePair(p)).length;
    if (protectCount) body.append(el('p','wb-scene-advice',
      '清理动态附件前，将核验并保存 ' + protectCount + ' 张自选静图到「精选集/最佳瞬间」。原始照片保留在原位。'));

    // Soft unviewed events hint + 1-click audit jump
    if ((c.unviewed_events || 0) > 0 || (cl.discard_primary_count || 0) > 0) {
      const hint = el('div', 'wb-banner is-warn');
      hint.style.marginBottom = '0';
      const msg = (c.unviewed_events || 0) > 0
        ? `提示：还有 ${c.unviewed_events} 个事件尚未标为「已查看」（不阻塞清理，但建议先确认淘汰列表）。`
        : '清理后选片台仍可随时继续浏览、导出精选集或调整剩余素材，不会被锁定。';
      hint.append(el('span', '', msg));
      if ((cl.discard_primary_count || 0) > 0) {
        hint.append(btn(`← 先检查这 ${cl.discard_primary_count} 项`, 'wb-btn wb-btn-sm wb-btn-warn', () => {
          dlg.close();
          ui.eventKey = null;
          ui.status = 'discard';
          ui.media = 'all';
          writeUrl(true);
          render();
        }));
      }
      body.append(hint);
    }

    const trashName = model.windows ? '回收站' : '废纸篓';
    // Radio 1: OS Trash (Recommended)
    const rTrash = el('label', 'wb-radio-card');
    const inTrash = el('input');
    inTrash.type = 'radio'; inTrash.name = 'cleanup-mode'; inTrash.value = 'trash'; inTrash.checked = true;
    const dTrash = el('div');
    dTrash.append(
      el('strong', '', '移入系统' + trashName + '（推荐）'),
      el('p', '', '在 Windows 回收站选中原件并点「还原」，或在 Mac 废纸篓点「放回原处」。清空后无法从这里恢复。网络盘或移动盘建议改选「待清理」文件夹。')
    );
    rTrash.append(inTrash, dTrash);

    // Radio 2: Root 待清理 outbox folder
    const rFolder = el('label', 'wb-radio-card');
    const inFolder = el('input');
    inFolder.type = 'radio'; inFolder.name = 'cleanup-mode'; inFolder.value = 'folder';
    const dFolder = el('div');
    dFolder.append(
      el('strong', '', '移入根目录「待清理」文件夹'),
      el('p', '', '集中移到根目录「待清理/」供你最后核对。你随时可以在 Finder / 资源管理器直接删掉整个文件夹，工作台会自动同步，不会报错或要求还原。')
    );
    rFolder.append(inFolder, dFolder);
    body.append(rTrash, rFolder);

    // Optional tidy checkbox (off by default)
    const tidyTotal = (cl.screenshot_count || 0) + (cl.screen_video_count || 0);
    if (tidyTotal > 0) {
      const tidyLabel = el('label', 'wb-tidy-check');
      const tidyInput = el('input');
      tidyInput.type = 'checkbox';
      tidyInput.checked = false;
      tidyInput.addEventListener('change', () => {
        includeTidy = tidyInput.checked;
        syncSubmitLabel();
      });
      const tidyText = el('span', '',
        `同时将截图 (${cl.screenshot_count || 0}) 与录屏 (${cl.screen_video_count || 0}) 整理到根目录「截图与录屏」（可选，默认关闭）`);
      tidyLabel.append(tidyInput, tidyText);
      body.append(tidyLabel);
    }

    const errBox = el('p', 'wb-reassure');
    errBox.style.color = 'var(--text-danger)';
    errBox.style.margin = '0';
    errBox.hidden = true;
    body.append(errBox);

    const foot = el('div', 'wb-dlg-foot');
    const cancelBtn = btn('取消', 'wb-btn wb-btn-subtle', () => dlg.close());
    const confirmBtn = editBtn('', 'wb-btn wb-btn-primary', async () => {
      confirmBtn.disabled = true;
      errBox.hidden = true;
      confirmBtn.textContent = '正在执行清理…';
      try {
        const res = await postJson('cleanup', {
          mode,
          include_tidy: includeTidy,
          token: includeTidy ? cl.token_with_tidy : cl.token,
        });
        dlg.close();
        await load(true);
        const actions = [];
        if (res.outbox_path || res.tidy_path) {
          actions.push(['打开文件夹', () => postJson('open_folder', { path: res.outbox_path || res.tidy_path })]);
        }
        if (res.undo?.available) {
          actions.push(['撤销上次清理', () => runUndoCleanup()]);
        }
        const msg = mode === 'trash'
          ? `已将 ${res.trashed_count} 个文件移入系统${trashName}（约 ${fmtBytes(res.freed_bytes)}）${res.moved_tidy_count ? `，另整理 ${res.moved_tidy_count} 项截图/录屏` : ''} · 选片台可继续使用`
          : `已将 ${res.moved_outbox_count} 个文件移入「待清理」文件夹（约 ${fmtBytes(res.freed_bytes)}）${res.moved_tidy_count ? `，另整理 ${res.moved_tidy_count} 项截图/录屏` : ''}`;
        showToast(msg, actions);
      } catch (err) {
        errBox.textContent = err.message;
        errBox.hidden = false;
        confirmBtn.disabled = false;
        syncSubmitLabel();
      }
    });

    function syncSubmitLabel() {
      const hasDiscard = (cl.discard_file_count || 0) > 0;
      const hasTidy = includeTidy && tidyTotal > 0;
      confirmBtn.disabled = !hasDiscard && !hasTidy;
      if (!hasDiscard && hasTidy) {
        confirmBtn.textContent = `确认整理 ${tidyTotal} 项截图与录屏`;
      } else if (mode === 'trash') {
        confirmBtn.textContent = `确认移入${trashName} (${cl.discard_primary_count || 0} 项 · ${fmtBytes(cl.discard_bytes)})`;
      } else {
        confirmBtn.textContent = `确认移入「待清理」(${cl.discard_primary_count || 0} 项 · ${fmtBytes(cl.discard_bytes)})`;
      }
    }

    inTrash.addEventListener('change', () => { if (inTrash.checked) { mode = 'trash'; syncSubmitLabel(); } });
    inFolder.addEventListener('change', () => { if (inFolder.checked) { mode = 'folder'; syncSubmitLabel(); } });
    syncSubmitLabel();

    foot.append(cancelBtn, confirmBtn);
    dlg.append(head, body, foot);
    document.body.append(dlg);
    dlg.onclose = () => dlg.remove();
    dlg.showModal();
  }

  async function runUndoCleanup() {
    try {
      const res = await postJson('cleanup-undo', {});
      await load(true);
      showToast(`已恢复 ${res.restored} 个文件到原始位置。`);
    } catch (err) {
      showToast(err.message);
    }
  }

  // ── Photo Lightbox + Live Photo Player ──
  function openLightbox(photoList, startIndex, autoPlayLive = false, editMoment = false) {
    let idx = startIndex;
    let zoomed = false;
    const momentCache = new Map();
    let preferLive = autoPlayLive;
    let muted = false;
    let swipe = null;
    let suppressClickUntil = 0;

    const dlg = el('dialog', 'wb-dialog wb-lightbox');
    const head = el('div', 'wb-dlg-head');
    const titleEl = el('h2', '', '');
    titleEl.id = 'wb-lb-title';
    titleEl.setAttribute('aria-live', 'polite');
    dlg.setAttribute('aria-labelledby', titleEl.id);
    const headRight = el('div', 'wb-event-actions');
    const zoomBtn = btn('放大', 'wb-btn wb-btn-sm', () => {
      zoomed = !zoomed;
      stage.classList.toggle('is-zoomed', zoomed);
      zoomBtn.textContent = zoomed ? '还原比例' : '放大';
    });
    const liveToggleBtn = btn('▶ 播放实况', 'wb-btn wb-btn-sm', () => {
      preferLive = !stage.querySelector('video');
      const at = Number(body.querySelector('.wb-moments')?.dataset.seek || 0);
      drawSlide();
      const player = stage.querySelector('video');
      if (player && at) player.currentTime = at;
      dlg.focus();
    });
    const close = btn('×', 'wb-dlg-close', () => dlg.close());
    close.setAttribute('aria-label', '关闭');
    liveToggleBtn.title = '切换实况和静图 (L)';
    headRight.append(liveToggleBtn, zoomBtn, close);
    head.append(titleEl, headRight);

    const body = el('div', 'wb-dlg-body');
    const stage = el('div', 'wb-lb-stage');
    const infoBar = el('p', 'wb-scene-advice');
    infoBar.style.margin = '0';
    const viewport = el('div', 'wb-lb-viewport');
    const move = offset => {
      if (idx + offset < 0 || idx + offset >= photoList.length) return;
      idx += offset;
      drawSlide();
      dlg.focus();
    };
    const prev = btn('‹', 'wb-lb-arrow prev', () => move(-1));
    const next = btn('›', 'wb-lb-arrow next', () => move(1));
    prev.setAttribute('aria-label', '上一张');
    next.setAttribute('aria-label', '下一张');
    const tools = el('div', 'wb-lb-tools');
    const replay = btn('↻ 重播', '', () => {
      const video = stage.querySelector('video');
      if (!video) return;
      video.currentTime = 0;
      video.play().catch(() => showToast('请使用视频播放键重试'));
    });
    replay.title = '重播实况 (Space)';
    const sound = btn('', '', () => {
      const video = stage.querySelector('video');
      if (video) video.muted = !video.muted;
    });
    sound.title = '切换静音 (M)';
    tools.append(el('span', '', '● LIVE'), replay, sound);
    viewport.append(stage, tools, prev, next);
    const audioBar = el('section', 'wb-live-audio');
    audioBar.setAttribute('aria-label', '实况原声');
    body.append(viewport, audioBar, infoBar);
    let captions = true;
    const linesByKey = new Map();
    async function showSound(item, player) {
      const s = item.sound;
      const summary = el('span', '', window.soundPanel.evidence(s));
      audioBar.replaceChildren(summary);
      if (s.failed) audioBar.append(el('span', '', '请在「声音能力」补充分析。'));
      if (!s.any) return;
      try {
        let lines = linesByKey.get(s.key);
        if (!lines) {
          const response = await fetch(base + 'live-sound/' + item.id, {cache:'no-store'});
          if (!response.ok) throw Error();
          const data = await response.json();
          if (data.key !== s.key) throw Error();
          lines = data.cues.sort((a,b) => a.at-b.at);
          linesByKey.set(s.key, lines);
        }
        if (!summary.isConnected) return;
        if (player && s.speech) {
          const caption = el('span', 'wb-live-caption');
          stage.append(caption);
          const sync = () => {
            const t = player.currentTime;
            const phrase = captions && !player.seeking && player.readyState >= 2 && lines.find(c => c.kind === 'speech' && t >= c.at && t < c.end);
            caption.textContent = phrase ? phrase.text : '';
            caption.hidden = !phrase;
          };
          const cc = btn('自动字幕', 'wb-sound-link', () => {
            captions = !captions;
            cc.setAttribute('aria-pressed', String(captions));
            sync();
          });
          cc.setAttribute('aria-pressed', String(captions));
          audioBar.append(cc);
          player.addEventListener('timeupdate', sync);
          player.addEventListener('playing', sync);
          player.addEventListener('seeked', sync);
          player.addEventListener('error', () => caption.remove());
          sync();
        }
        const cues = el('div', 'wb-live-cues');
        for (const c of lines) {
          const text = (c.id === s.cue ? 'AI 引用 · ' : '') + '▶ ' + c.at.toFixed(2) + ' 秒　' +
            (c.kind === 'ambient' ? '疑似' : '') + c.text;
          const jump = btn(text, 'wb-sound-link', () => {
            preferLive = true;
            muted = false;
            drawSlide(false, c.at);
          });
          cues.append(jump);
        }
        audioBar.append(cues);
      } catch {
        if (summary.isConnected) audioBar.append(el('span', '', '原声线索有变，请刷新后重试。'));
      }
    }
    stage.addEventListener('touchstart', e => {
      const t = e.touches[0];
      swipe = !zoomed && e.touches.length === 1 && photoList.length > 1 &&
        !(e.target.closest('button') || (e.target.tagName === 'VIDEO' &&
          t.clientY > e.target.getBoundingClientRect().bottom - 56)) ? t : null;
    }, { passive: true });
    stage.addEventListener('touchcancel', () => { swipe = null; });
    stage.addEventListener('touchend', e => {
      if (!swipe) return;
      const t = e.changedTouches[0];
      const dx = t.clientX - swipe.clientX, dy = t.clientY - swipe.clientY;
      swipe = null;
      if (Math.abs(dx) < 48 || Math.abs(dx) < 1.5 * Math.abs(dy)) return;
      if (e.cancelable) e.preventDefault();
      suppressClickUntil = performance.now() + 350;
      move(dx < 0 ? 1 : -1);
    }, { passive: false });
    stage.addEventListener('click', e => {
      if (performance.now() < suppressClickUntil) {
        e.preventDefault();
        e.stopPropagation();
      }
    }, true);

    const foot = el('div', 'wb-dlg-foot');

    function currentItem() {
      const freshMap = new Map((model?.items || []).map(i => [i.id, i]));
      const ref = photoList[idx];
      return freshMap.get(ref.id) || ref;
    }

    function drawSlide(showSaved = false, cueAt = 0) {
      body.querySelector('.wb-moments')?.remove();
      const item = currentItem();
      const hasLive = Boolean(activeLivePair(item));
      const coverUrl = photoThumbUrl(item);
      const playingLive = preferLive && hasLive && !showSaved;
      prev.hidden = idx === 0;
      next.hidden = idx === photoList.length - 1;
      tools.hidden = !hasLive;
      replay.hidden = sound.hidden = !playingLive;
      body.scrollTop = 0;
      const oldVideo = stage.querySelector('video');
      if (oldVideo) {
        oldVideo.pause();
        oldVideo.remove();
        oldVideo.removeAttribute('src');
        oldVideo.load();
      }
      zoomed = false;
      stage.classList.remove('is-zoomed', 'has-frame');
      zoomBtn.textContent = '放大';
      zoomBtn.hidden = playingLive || !coverUrl;
      liveToggleBtn.hidden = !hasLive;
      liveToggleBtn.textContent = playingLive ? '查看静图' : '▶ 播放实况';

      titleEl.textContent = `${basename(item.path)}  (${idx + 1} / ${photoList.length})`;
      stage.replaceChildren();
      if (playingLive && hasLive) {
        const video = el('video');
        video.controls = true;
        video.playsInline = true;
        video.preload = 'auto';
        video.muted = muted;
        const syncSound = () => {
          if (!stage.contains(video)) return;
          muted = video.muted;
          sound.textContent = muted ? '开启声音' : '静音';
          sound.setAttribute('aria-label', muted ? '开启声音' : '静音');
        };
        video.onvolumechange = syncSound;
        if (coverUrl) video.poster = coverUrl;
        const statusEl = el('button', 'wb-lb-status', '正在准备实况预览…');
        statusEl.type = 'button';
        statusEl.disabled = true;
        const setAction = (label, handler) => {
          statusEl.disabled = false;
          statusEl.hidden = false;
          statusEl.textContent = label;
          statusEl.classList.add('is-action');
          statusEl.onclick = handler;
        };
        video.onplaying = () => { statusEl.hidden = true; };
        video.onended = () => {
          if (!stage.contains(video)) return;
          // Natural completion restores the saved still, even before the strip loads.
          if (!video.ended) return;
          if (coverUrl) return drawSlide(true);
          if (!video.controls) return;
          setAction('▶ 重播实况', () => {
            statusEl.hidden = true;
            video.currentTime = 0;
            video.play().catch(() => {});
          });
        };
        video.onerror = () => {
          if (!stage.contains(video)) return;
          video.remove();
          replay.hidden = sound.hidden = true;
          if (coverUrl) {
            const fallbackImg = el('img');
            fallbackImg.alt = basename(item.path);
            fallbackImg.src = coverUrl;
            stage.prepend(fallbackImg);
          }
          setAction('实况加载失败，点此重试', () => drawSlide());
        };
        video.src = base + 'live/' + item.id;
        if (cueAt) video.currentTime = cueAt;
        stage.append(video, statusEl);
        syncSound();
        video.play().catch(() => {
          if (!stage.contains(video) || !video.paused) return;
          setAction('▶ 点击播放', () => {
            statusEl.hidden = true;
            video.play().catch(() => {});
          });
        });
      } else if (coverUrl) {
        const img = el('img');
        img.alt = basename(item.path);
        img.src = coverUrl;
        img.addEventListener('click', () => zoomBtn.click());
        stage.append(img);
      } else {
        stage.append(el('span', 'wb-lb-status', item.live_cover_source === 'unavailable' ? '实况封面暂不可用' : '暂无预览'));
      }

      audioBar.replaceChildren();
      audioBar.hidden = !hasLive || !item.sound;
      if (!audioBar.hidden) showSound(item, stage.querySelector('video'));
      dlg.classList.toggle('has-moments', hasLive);
      if (hasLive || item.live_still) {
        const panel = el('section', 'wb-moments');
        panel.setAttribute('aria-label', '最佳瞬间');
        viewport.after(panel);
        const focusSuggestion = editMoment;
        editMoment = false;
        momentPanel(panel, item, stage, focusSuggestion, () => {
          if (zoomed) zoomBtn.click();
        }, () => {
          drawSlide(true);
        }, momentCache).catch(err => {
          const status = panel.querySelector('[role=status]');
          if (status) status.textContent = err.message;
        });
      }
      drawDetails();
    }

    function drawDetails() {
      const item = currentItem();
      const st = photoStatus(item);
      const hasLive = Boolean(activeLivePair(item));
      const soundLost = hasLive && item.live_sound_keep && (st === 'discard' || item.live_mode === 'static');
      infoBar.replaceChildren();
      if (hasLive && st !== 'keep') infoBar.append(el('span','wb-live-warn','当前照片未保留，设为静图不会改变保留状态。'));
      if (item.live_still) infoBar.append(el('strong','wb-lb-reason','已更换静图 · ' + (item.live_still.ms/1000).toFixed(3) + ' 秒'));

      if (item.reason) infoBar.append(el('span', 'wb-lb-reason', item.reason));
      if (hasLive && item.live_sound_advice) {
        const verdict = item.live_sound_keep ? '建议保留完整实况' : '建议回听';
        infoBar.append(el('span', 'wb-lb-reason', verdict + ' · ' + item.live_sound_advice));
      }
      if (soundLost) infoBar.append(el('span', 'wb-live-warn', '当前选择不会保留这段原声'));
      infoBar.append(el('span', 'wb-lb-meta', [
        item.display_time, fmtBytes(item.size),
        item.live_cover_source === 'video' ? '封面取自实况视频' : '',
      ].filter(Boolean).join(' · ')));

      foot.replaceChildren();
      const navLeft = el('div', 'wb-event-actions');
      if (hasLive) {
        navLeft.setAttribute('role', 'group');
        navLeft.setAttribute('aria-label', '保留方式');
        for (const [value, label] of [['complete', '完整实况'], ['static', '仅留静图']]) {
          const active = (item.live_mode || 'complete') === value;
          const choice = editBtn((active ? '✓ ' : '') + label, 'wb-btn wb-btn-sm', async () => {
            if (active) return;
            await postJson('live_mode', {id: item.id, value});
            await load(true);
            drawDetails();
          });
          choice.setAttribute('aria-pressed', String(active));
          choice.disabled = st !== 'keep';
          navLeft.append(choice);
        }
        if (st !== 'keep') navLeft.append(el('small', '', '保留后可调整'));
        else if (item.live_mode === 'static') navLeft.append(el('small', 'wb-live-warn', item.live_still ?
          '清理前将自选静图保存到精选集/最佳瞬间，再移除动态和原声' : '清理时移除动态和原声'));
      }
      const decRight = el('div', 'wb-event-actions');
      decRight.append(
        editBtn(st === 'keep' ? '✓ 已保留' : '保留', 'wb-btn wb-btn-sm' + (st === 'keep' ? ' wb-btn-primary' : ''), async () => {
          await postJson('selection', { id: item.id, selection: true });
          await load(true);
          drawDetails();
        }),
        editBtn(st === 'discard' ? '✕ 待淘汰' : '淘汰', 'wb-btn wb-btn-sm' + (st === 'discard' ? ' wb-btn-warn' : ''), async () => {
          await postJson('selection', { id: item.id, selection: false });
          await load(true);
          drawDetails();
        }),
        editBtn(st === 'hold' ? '取消待复核' : '标为待复核', 'wb-btn wb-btn-sm', async () => {
          await postJson('hold', { id: item.id, hold: st !== 'hold' });
          await load(true);
          drawDetails();
        })
      );
      foot.append(navLeft, decRight);
    }

    dlg.addEventListener('keydown', (e) => {
      if (e.target.matches('input[type=range]') || e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return;
      const key = e.key.toLowerCase();
      if (key === 'arrowleft' || key === 'arrowright') {
        e.preventDefault();
        move(key === 'arrowleft' ? -1 : 1);
      } else if (key === 'l' && !liveToggleBtn.hidden) liveToggleBtn.click();
      else if (key === 'm' && !sound.hidden && !e.repeat) sound.click();
      else if (key === ' ' && !replay.hidden && !e.target.closest('button:focus-visible')) {
        e.preventDefault();
        if (!e.repeat) replay.click();
      }
    });

    dlg.append(head, body, foot);
    document.body.append(dlg);
    dlg.onclose = () => {
      stage.querySelector('video')?.pause();
      momentCache.clear();
      lightboxState = null;
      dlg.remove();
    };
    lightboxState = { dlg, drawSlide };
    dlg.showModal();
    drawSlide();

    dlg.focus();
  }

  // ── Photo Card Component ──
  function renderPhotoCard(item, peerList, peerIndex) {
    const st = photoStatus(item);
    const card = el('article', `wb-photo-card is-${st}`);
    card.dataset.feedbackId = item.id;
    card.dataset.itemId = item.id;
    card.id = 'feedback-' + item.id;

    const livePair = activeLivePair(item);
    const thumbUrl = photoThumbUrl(item);

    const thumb = el('div', 'wb-photo-thumb');
    if (thumbUrl) {
      const img = el('img');
      img.loading = 'lazy';
      img.decoding = 'async';
      img.alt = basename(item.path);
      img.src = thumbUrl;
      img.addEventListener('click', () => openLightbox(peerList, peerIndex, Boolean(livePair)));
      thumb.append(img);
    } else {
      thumb.append(el('div', 'wb-photo-placeholder',
        item.live_cover_source === 'unavailable' ? '封面暂不可用' : (item.error ? '预览失败' : '暂无预览')));
    }

    // Instant keep/discard toggle
    const chk = el('button', 'wb-check-btn' + (st === 'keep' ? ' is-checked' : st === 'hold' ? ' is-hold' : ''),
      st === 'keep' ? '✓' : st === 'hold' ? '?' : '');
    chk.type = 'button';
    chk.title = st === 'keep' ? '当前保留，点击改为待淘汰' : '点击改为保留';
    chk.setAttribute('aria-label', chk.title);
    chk.addEventListener('click', async (e) => {
      e.stopPropagation();
      try {
        await postJson('selection', { id: item.id, selection: st !== 'keep' });
        await load(true);
      } catch (err) {
        showToast(err?.message || '操作未保存，请刷新重试。');
      }
    });
    thumb.append(chk);

    // Live Photo badge
    if (livePair) {
      const hasSound = Boolean(item.sound?.any || item.live_sound_advice || item.live_sound_keep);
      const liveBtn = btn(hasSound ? '▶ LIVE · 有原声' : '▶ LIVE',
        'wb-live-pill' + (hasSound ? ' has-sound' : ''), (e) => {
          e.stopPropagation();
          openLightbox(peerList, peerIndex, true);
        });
      thumb.append(liveBtn);
    }

    const body = el('div', 'wb-photo-body');
    const top = el('div', 'wb-photo-top');
    const nameEl = el('span', 'wb-photo-name', basename(item.path));
    nameEl.title = basename(item.path);
    const verdict = st === 'hold'
      ? el('span', 'wb-badge is-warn', '待复核')
      : st === 'discard'
        ? el('span', 'wb-badge is-warn', item.user_modified ? '已标淘汰' : '待淘汰')
        : el('span', 'wb-badge is-keep', item.user_modified ? '已保留' : (item.recommendation === true ? 'AI 推荐保留' : '保留'));
    top.append(nameEl, verdict);
    if (item.live_still || liveSuggestion(item)) {
      const label = item.live_still ? '已更换静图' : '★ AI 推荐更佳瞬间';
      thumb.append(btn(label, 'wb-moment-badge', () => openLightbox(peerList, peerIndex, false, true)));
    }

    const reasonText = [
      item.reason && !item.reason.includes('尚未由') ? item.reason : '',
      item.live_sound_advice ? `原声：${item.live_sound_advice}` : '',
    ].filter(Boolean).join(' · ') || '默认保留在原位';
    const reason = el('p', 'wb-photo-reason', reasonText);
    const soundLostWarn = (livePair && item.live_sound_keep && (st === 'discard' || item.live_mode === 'static'))
      ? el('p', 'wb-live-warn', '当前选择不会保留这段原声')
      : null;

    const foot = el('div', 'wb-photo-foot');
    const metaBits = [fmtBytes(item.size)];
    if (livePair) metaBits.push(item.live_mode === 'static' ? '仅留静态图' : '完整实况');
    if (item.live_cover_source === 'video') metaBits.push('封面取自实况视频');
    foot.append(el('span', 'wb-photo-meta', metaBits.join(' · ')));

    const btns = el('div', 'wb-photo-btns');
    if (livePair && st === 'keep') {
      const nextMode = item.live_mode === 'static' ? 'complete' : 'static';
      btns.append(btn(item.live_mode === 'static' ? '改回实况' : '仅留静图', 'wb-mini-btn', async () => {
        await postJson('live_mode', { id: item.id, value: nextMode });
        await load(true);
      }));
    }
    btns.append(editBtn(st === 'hold' ? '已待复核' : '标为待复核', 'wb-mini-btn' + (st === 'hold' ? ' is-active' : ''), async () => {
      await postJson('hold', { id: item.id, hold: st !== 'hold' });
      await load(true);
    }));
    foot.append(btns);

    body.append(top, reason);
    if (livePair && (item.sound?.any || item.sound?.failed)) {
      body.append(btn(window.soundPanel.evidence(item.sound), 'wb-sound-link', () =>
        openLightbox(peerList, peerIndex, false)));
    }
    if (soundLostWarn) body.append(soundLostWarn);
    body.append(foot);
    card.append(thumb, body);
    return card;
  }

  // ── Video Card Wrapper (Embeds next-video.js) ──
  function renderVideoBlock(videoItem) {
    const slot = el('div', 'wb-video-slot');
    slot.dataset.itemId = videoItem.id;
    if (window.eventVideo && videoItem && !videoItem.unprepared) {
      slot.append(window.eventVideo.card(videoItem));
      return slot;
    }
    const fallback = el('div', 'wb-other-card');
    fallback.append(
      el('strong', '', videoItem?.name || '独立视频'),
      el('p', 'wb-photo-reason', videoItem?.reason || '视频预览尚未准备。准备好即可启用智能速览与高光剪辑。'),
      ...previewButtons()
    );
    slot.append(fallback);
    return slot;
  }

  // ── Controls Bar (Folder Level) ──
  // The receipt, active media coverage and the user's current picks can differ.
  // A passed receipt alone doesn't say every video was checked or every hold cleared.
  function reviewOutcome(rs, t) {
    const v = rs.verification || {}, ph = rs.photos || {}, vd = rs.videos || {};
    const counts = model.counts || {};
    const alerts = [], facts = [];
    const passed = v.passed && v.status === 'passed' && v.pending_count === 0;
    if (v.pending_count > 0) alerts.push(t(`${v.pending_count} 项待办`, `${v.pending_count} pending`));
    if (v.status === 'in_progress') alerts.push(t('核验进行中', 'Verification in progress'));
    else if (!passed) alerts.push(t('核验未完成', 'Verification incomplete'));

    const holds = counts.hold ?? ph.held;
    if (holds) alerts.push(t(`${holds} 项待复核`, `${holds} on hold`));
    // Keeping a Live Photo as a still can queue just its motion file.
    const files = model.cleanup?.discard_file_count;
    if (files && !counts.discard && !ph.discarded) {
      alerts.push(t(`${files} 个文件列入清理计划`, `${files} file${files === 1 ? '' : 's'} in cleanup plan`));
    }
    const clips = model.coverage?.awaiting_confirmation ?? model.coverage?.pending;
    if (clips) alerts.push(t(`${clips} 条短片待确认`, `${clips} unconfirmed clip${clips === 1 ? '' : 's'}`));
    const unknown = model.coverage?.playback_unknown;
    if (unknown) alerts.push(t(`${unknown} 条短片未能确认可播放`, `Playback unverified for ${unknown} clip${unknown === 1 ? '' : 's'}`));
    const screens = new Set(model.extras?.screen);
    if (model.errors?.length || model.items.some(i => i.kind === 'photo' && (i.analysis_unavailable || i.error)) ||
        model.video?.items?.some(i => i.preview_unavailable && !i.screen_recording && !screens.has(i.id))) {
      alerts.push(t('预览或分析异常', 'Preview or analysis issue'));
    }

    const allPhotos = ph.total > 0 && !vd.total && ph.kept === ph.total &&
      ph.reviewed === ph.total && !alerts.length;
    if (allPhotos) {
      facts.push(t(`${ph.total} 张照片全部保留`, ph.total === 1 ? '1 photo kept' : `All ${ph.total} photos kept`));
    } else {
      function coverage(label, done, total) {
        if (!total) return;
        const count = `${done ?? 0}/${total}`;
        if (done !== total) alerts.push(t(`${label}仅核验 ${count}`, `${label} ${count} checked`));
        else facts.push(`${label} ${count}`);
      }
      coverage(t('照片', 'Photos'), ph.reviewed, ph.total);
      coverage(t('视频', 'Videos'), vd.grounded, (vd.total || 0) - (vd.protected || 0));
      if (vd.protected) facts.push(t(`${vd.protected} 条视频沿用手动编辑`, `Edits preserved on ${vd.protected} video${vd.protected === 1 ? '' : 's'}`));
      const kept = vd.total ? counts.keep : ph.kept;
      const discarded = vd.total ? counts.discard : ph.discarded;
      if (!ph.total && !vd.total) facts.push(t('当前无可选照片或视频', 'No eligible photos or videos'));
      else if (kept != null) facts.push(t(`已保留 ${kept} 项`, `${kept} kept`));
      if (discarded) facts.push(t(`${discarded} 项待淘汰`, `${discarded} marked for removal`));
    }
    if (!alerts.length && (ph.total || vd.total) && !locked() && !model.v1_guard && !counts.discard && !ph.discarded) {
      facts.push(t('无待办', 'Nothing pending'));
    }
    return { alerts, facts, passed };
  }

  function renderEvidence(grid, rs, t, outcome) {
    const ph = rs.photos || {}, lp = rs.live_photos || {}, vd = rs.videos || {}, ev = rs.events || {};
    grid.replaceChildren();
    function group(...rows) {
      const list = el('dl');
      for (const [label, value] of rows) {
        if (!value) continue;
        list.append(el('dt', '', label), el('dd', '', value));
      }
      grid.append(list);
    }
    if (ph.total) group(
      [t('照片核验', 'Photos checked'), `${ph.reviewed ?? 0}/${ph.total}`],
      [t('保留', 'Kept'), vd.total && ph.kept != null && String(ph.kept)],
      [t('待淘汰', 'Marked for removal'), vd.total && ph.discarded],
      [t('待复核', 'On hold'), vd.total && ph.held],
      [t('质量观察', 'Quality notes'), ph.quality_tagged],
      [t('同组复核', 'Groups checked'), ph.groups_checked],
      [t('相邻分界', 'Boundaries checked'), ph.boundaries_checked]
    );
    if (lp.total) group(
      [t('实况照片', 'Live Photos'), lp.total],
      [t('最佳瞬间建议', 'Best Moment suggestions'), lp.best_moment_suggested],
      [t('原声核对', 'Sound checked'), lp.sound_reviewed]
    );
    const reviewable = (vd.total || 0) - (vd.protected || 0);
    if (vd.total) group(
      [t('视频核验', 'Videos checked'), reviewable && `${vd.grounded ?? 0}/${reviewable}`],
      [t('沿用手动编辑', 'Video edits preserved'), vd.protected],
      [t('三帧高光', 'Highlights'), vd.highlights],
      [t('精选片段', 'Excerpts'), vd.excerpts],
      [t('无声静景保留', 'Silent videos kept'), vd.silent_kept]
    );
    if (ev.total_events) group(
      [t('已记录事件', 'Recorded events'), ev.total_events],
      [t('日常随拍', 'Daily snapshots'), ev.daily_snapshots]
    );
    group(
      [t('本轮核验', 'Run verification'), outcome.passed && outcome.alerts.length && t('通过', 'Passed')],
      [t('核验范围', 'Review scope'), rs.scope === 'visual_and_sound' ? t('画面 + 本机声音', 'Visual + local sound') : t('仅画面', 'Visual only')],
      [t('运行目录', 'Run folder'), rs.storage_slot || '.photo-curator/v2.1']
    );
  }

  // Keep the controls mounted while Help changes language or late counts arrive.
  function refreshUsage(host = main.querySelector('.wb-verify-summary')) {
    if (!host || !window.reviewUsage) return;
    const { t, renderEfficiency, renderUsage } = window.reviewUsage;
    const rs = model.review_summary;
    const glance = host.querySelector('.wb-efficiency');
    const method = host.querySelector('.pc-method');
    const notes = method.querySelector('div');
    renderEfficiency(glance, rs);
    renderUsage(host.querySelector('.pc-usage'), rs, notes);
    method.hidden = !notes.childElementCount;
    method.querySelector('summary').textContent = t('统计范围与计算方法', 'Scope and calculation');
    const toggle = host.querySelector('.wb-usage-toggle');
    toggle.hidden = !glance.textContent || rs.usage?.status === 'no_calls';
    toggle.textContent = !rs.usage || rs.usage.status === 'unavailable'
      ? t('用量说明', 'Why unavailable?') : t('用量明细', 'Token details');
    host.querySelector('#wb-usage').hidden = toggle.hidden || toggle.getAttribute('aria-expanded') !== 'true';
  }

  function refreshVerification(host = main.querySelector('.wb-verify-summary')) {
    if (!host || !window.reviewUsage) return;
    const { t } = window.reviewUsage;
    const rs = model.review_summary;
    host.lang = t('zh-CN', 'en');
    host.setAttribute('aria-label', t('本轮核验摘要', 'Review summary'));
    const outcome = reviewOutcome(rs, t);
    const result = host.querySelector('.wb-result');
    result.replaceChildren();
    if (locked()) result.append(el('span', '', t('已有选片核验', 'Previous review')));
    if (!outcome.alerts.length) result.append(el('strong', 'is-passed', t('核验通过', 'Verified')));
    for (const warning of outcome.alerts) result.append(el('strong', 'is-warning', warning));
    for (const fact of outcome.facts) result.append(el('span', '', fact));
    host.querySelector('.wb-verify-head').textContent = t('核验详情', 'Review details');
    renderEvidence(host.querySelector('.wb-verify-grid'), rs, t, outcome);
    host.querySelector('.wb-verify-safe').textContent = t(
      '建议依据本机素材，原件始终留在原位且未改动。',
      'Suggestions use local media. Originals stay in place, unchanged.'
    );
    host.querySelector('.wb-verify-link').textContent = t('查看 AI 如何给出这些建议 →', 'How AI made these suggestions →');
  }
  document.addEventListener('review-language', () => {
    if (model?.scan_issue) return render();
    refreshVerification();
    refreshUsage();
  });

  function verificationSummary() {
    const host = el('section', 'wb-verify-summary');
    host.dataset.verifySummary = 'true';
    const bar = el('div', 'wb-review-bar');
    function disclosure(className, id, content) {
      const panel = el('div');
      panel.id = id;
      panel.setAttribute('role', 'group');
      panel.setAttribute('aria-labelledby', id + '-button');
      panel.hidden = true;
      const toggle = btn('', className, () => {
        panel.hidden = !panel.hidden;
        toggle.setAttribute('aria-expanded', String(!panel.hidden));
      });
      toggle.id = id + '-button';
      toggle.setAttribute('aria-controls', id);
      toggle.setAttribute('aria-expanded', 'false');
      const unit = el('div', 'wb-review-unit');
      unit.append(content, toggle);
      bar.append(unit);
      return panel;
    }
    const evidence = disclosure('wb-verify-head', 'wb-evidence', el('div', 'wb-result'));
    const foot = el('div', 'wb-verify-foot');
    const guide = btn('', 'wb-verify-link', () => window.openReviewHelpTopic('ai-how', guide));
    foot.append(el('span', 'wb-verify-safe'), guide);
    evidence.append(el('div', 'wb-verify-grid'), foot);

    const usage = disclosure('wb-usage-toggle', 'wb-usage', el('span', 'wb-efficiency'));
    const method = el('details', 'pc-method');
    method.append(el('summary'), el('div'));
    usage.append(el('div', 'pc-usage'), method);
    host.append(bar, evidence, usage);
    refreshVerification(host);
    refreshUsage(host);
    return host;
  }

  function renderFolderControls(maps) {
    const c = model.counts || {};
    const cl = model.cleanup || {};
    const dup = model.duplicates || {};

    const box = el('section', 'wb-controls');

    // Row 1: Title + reassurance
    const r1 = el('div', 'wb-title-row');
    const left1 = el('div', 'wb-title-left');
    left1.append(
      el('h1', 'wb-folder-title', model.folder || '选片工作台'),
      el('span', 'wb-reassure', '已自动保存 · 原件未移动')
    );
    if (model.cleared_count > 0) {
      left1.append(el('span', 'wb-cleared-chip', `已清理 ${model.cleared_count} 项`));
    }
    r1.append(left1);
    box.append(r1);

    if (model.report?.status === 'ready' && window.curationTiming) {
      const report = el('div', 'wb-time-report');
      window.curationTiming(report, model.report);
      if (report.firstElementChild) box.append(report);
    }

    const rs = model.review_summary;
    if (rs && (rs.verification?.passed || rs.verification?.pending_count > 0 ||
        rs.verification?.status === 'in_progress' || rs.photos?.reviewed > 0 || rs.videos?.grounded > 0)) {
      box.append(verificationSummary());
    }

    // Row 2: Orthogonal Lens (Left) × Media Type (Right)
    const r2 = el('div', 'wb-axis-row');

    const lensSeg = el('div', 'wb-seg');
    lensSeg.setAttribute('role', 'group');
    lensSeg.setAttribute('aria-label', '组织方式');
    const lenses = [
      ['events', '按事件', `${(model.events || []).length}`],
      ['duplicates', '相似与重复', `${dup.total_groups || 0}组`],
      ['time', '按时间', ''],
    ];
    for (const [key, label, count] of lenses) {
      const b = el('button', 'wb-seg-btn');
      b.type = 'button';
      b.dataset.lens = key;
      b.setAttribute('aria-pressed', String(ui.media !== 'other' && ui.group === key));
      b.append(document.createTextNode(label));
      if (count) b.append(el('span', 'wb-seg-count', count));
      b.addEventListener('click', () => {
        ui.group = key;
        if (ui.media === 'other') ui.media = 'all';
        writeUrl(false);
        render();
      });
      lensSeg.append(b);
    }
    r2.append(lensSeg);

    // Media type filter (auto-hide empty types; collapse if only 1 type exists)
    const mediaCandidates = [
      ['photos', '照片', c.photos || 0],
      ['videos', '视频', c.videos || 0],
      ['other', '其他', c.other || 0],
    ].filter(([, , n]) => n > 0);

    if (mediaCandidates.length >= 2) {
      const mediaSeg = el('div', 'wb-seg');
      mediaSeg.setAttribute('role', 'group');
      mediaSeg.setAttribute('aria-label', '素材类型');
      const tabs = [['all', '全部', c.all || 0], ...mediaCandidates];
      for (const [key, label, n] of tabs) {
        const b = el('button', 'wb-seg-btn');
        b.type = 'button';
        b.dataset.media = key;
        b.setAttribute('aria-pressed', String(ui.media === key));
        b.append(document.createTextNode(label), el('span', 'wb-seg-count', String(n)));
        b.addEventListener('click', () => {
          ui.media = key;
          writeUrl(false);
          render();
        });
        mediaSeg.append(b);
      }
      r2.append(mediaSeg);
    }
    box.append(r2);

    // Row 3: Status Audit Pills (Left) + Search / Filter / Batch (Right)
    const r3 = el('div', 'wb-audit-row');
    const pills = el('div', 'wb-status-pills');
    pills.append(el('span', 'wb-total-label', `共 ${c.all || 0} 项`));

    const statusDefs = [
      ['keep', 'is-keep', `保留 ${c.keep || 0}`],
      ['discard', 'is-discard', `待淘汰 ${c.discard || 0}` + (cl.discard_bytes ? ` · ${fmtBytes(cl.discard_bytes)}` : '')],
      ['hold', 'is-hold', `待复核 ${c.hold || 0}`],
    ];
    for (const [key, cls, label] of statusDefs) {
      const p = el('button', `wb-pill ${cls}`);
      p.type = 'button';
      p.dataset.status = key;
      p.setAttribute('aria-pressed', String(ui.status === key));
      p.append(el('span', 'wb-dot'), document.createTextNode(label));
      p.addEventListener('click', () => {
        ui.status = ui.status === key ? 'all' : key;
        writeUrl(false);
        render();
      });
      pills.append(p);
    }
    r3.append(pills);

    const tools = el('div', 'wb-tools');
    const searchInput = el('input', 'wb-search');
    searchInput.type = 'search';
    searchInput.placeholder = '搜索事件、场景、文件名或声音';
    searchInput.value = ui.search;
    searchInput.addEventListener('input', () => {
      ui.search = searchInput.value;
      renderContent(itemMaps());
    });
    tools.append(searchInput);

    // Smart Filter popover
    const filterMenu = window.deskMenu(ui.smart.size ? `筛选 (${ui.smart.size})` : '筛选');
    const allPhotos = model.items.filter(i => i.kind === 'photo');
    const smartDefs = [
      ['live_all', '实况照片 (' + allPhotos.filter(i=>activeLivePair(i,maps.allItems)).length + ')'],
      ['live_suggested', 'AI 推荐更佳瞬间 (' + allPhotos.filter(i=>liveSuggestion(i,maps.allItems)).length + ')'],
      ['live_changed', '已更换静图 (' + allPhotos.filter(i=>i.live_still).length + ')'],
      ['live_sound', `实况原声 (${c.live_sound || 0})`],
      ['sound_any', '有声音线索'], ['sound_speech', '有对白或字幕'], ['sound_ambient', '有环境声'],
      ['sound_pending', '声音待 AI 复核'], ['sound_reviewed', '声音已复核'],
      ['sound_cited', 'AI 已引用声音'], ['sound_failed', '声音分析失败'],
      ['video_highlight', `视频高光 (${c.video_highlights || 0})`],
      ['needs_review', '需复核或有相似对比'],
      ['modified', '已手动修改'],
      ['unavailable', '预览或分析异常'],
    ];
    for (const [key, label] of smartDefs) {
      const row = el('label', 'wb-check-row');
      const cb = el('input');
      cb.type = 'checkbox';
      cb.checked = ui.smart.has(key);
      cb.addEventListener('change', () => {
        if (cb.checked) ui.smart.add(key);
        else ui.smart.delete(key);
        filterMenu.close();
        render();
      });
      row.append(cb, document.createTextNode(label));
      filterMenu.panel.append(row);
    }
    if (ui.smart.size) {
      filterMenu.panel.append(el('div', 'wb-menu-sep'), btn('清除所有筛选', '', () => {
        ui.smart.clear();
        filterMenu.close();
        render();
      }));
    }
    tools.append(filterMenu.container);

    // Batch & Settings menu
    const batchMenu = window.deskMenu('批量与设置');
    const visiblePhotoIds = () => [...maps.photos.values()]
      .filter(p => matchesStatus(photoStatus(p)) && matchesSmartAndSearch(p, false, maps))
      .map(p => p.id);

    batchMenu.panel.append(
      el('div', 'wb-menu-label', '批量选择'),
      editBtn('将当前筛选照片全部保留', '', async () => {
        const ids = visiblePhotoIds();
        if (!ids.length) return showToast('当前没有可批量操作的照片。');
        batchMenu.close();
        await postJson('selection_batch', { ids, selection: true });
        await load(true);
        showToast(`已将 ${ids.length} 张照片设为保留。`);
      }),
      editBtn('将当前筛选照片全部淘汰', '', async () => {
        const ids = visiblePhotoIds();
        if (!ids.length) return showToast('当前没有可批量操作的照片。');
        batchMenu.close();
        await postJson('selection_batch', { ids, selection: false });
        await load(true);
        showToast(`已将 ${ids.length} 张照片标为待淘汰。`);
      }),
      editBtn('恢复全部照片为 AI 推荐', '', async () => {
        batchMenu.close();
        await postJson('reset', {});
        await load(true);
        showToast('已恢复 AI 照片推荐。');
      })
    );

    if ((c.live || 0) > 0) {
      batchMenu.panel.append(
        el('div', 'wb-menu-sep'),
        el('div', 'wb-menu-label', '实况照片模式'),
        editBtn('全部实况保留完整动态', '', async () => {
          batchMenu.close();
          await postJson('live_mode_all', { value: 'complete' });
          await load(true);
          showToast('已将全部实况照片设为保留完整动态。');
        }),
        editBtn('全部实况仅留静态图（省空间）', '', async () => {
          batchMenu.close();
          await postJson('live_mode_all', { value: 'static' });
          await load(true);
          showToast('已将全部实况照片设为仅留静态图，清理时将移除动态附件。');
        })
      );
    }

    // Strength preference
    const curStrength = model.analysis?.desired_strength || 'smart';
    batchMenu.panel.append(el('div', 'wb-menu-sep'), el('div', 'wb-menu-label', '筛选标准偏好'));
    for (const [val, label] of [['light', '宽松（少淘汰）'], ['smart', '智能平衡（默认）'], ['strict', '严格（只留精选）']]) {
      batchMenu.panel.append(editBtn((curStrength === val ? '✓ ' : '') + label, '', async () => {
        batchMenu.close();
        await postJson('strength', { value: val });
        await load(true);
        showToast(`筛选标准已设为「${label}」。`);
      }));
    }

    batchMenu.panel.append(el('div', 'wb-menu-sep'), el('div', 'wb-menu-label', '工具与目录'));
    if (model.video?.status === 'unprepared') batchMenu.panel.append(...previewButtons(() => batchMenu.close()));
    const audioTools = window.eventVideo?.audioTools();
    const command = (label, run) => batchMenu.panel.append((run === openAudioModal ? btn : editBtn)(label, '', () => {
      batchMenu.close();
      return run();
    }));
    if (model.audio?.enabled && model.audio.media_ready && audioTools?.pending) command('补充转写对白 · ' + audioTools.pending, audioTools.transcribe);
    if (model.audio?.enabled && model.audio.media_ready && audioTools?.eligible) command('批量分析视频与声音', audioTools.analyze);
    command('声音配置与分析覆盖', openAudioModal);
    batchMenu.panel.append(btn('在系统文件夹中打开原目录', '', async () => {
      batchMenu.close();
      await postJson('open_folder', {});
    }));
    if (cl.undo?.available) {
      batchMenu.panel.append(
        el('div', 'wb-menu-sep'),
        editBtn(`撤销上次清理（恢复 ${cl.undo.restorable_count} 个文件）`, '', () => {
          batchMenu.close();
          runUndoCleanup();
        })
      );
    }

    tools.append(batchMenu.container);
    r3.append(tools);
    box.append(r3);

    // Active smart filter chips
    if (ui.smart.size > 0) {
      const chipNames = Object.fromEntries(smartDefs);
      const chips = el('div', 'wb-active-chips');
      for (const flag of ui.smart) {
        const chip = el('span', 'wb-chip', chipNames[flag] || flag);
        chip.append(btn('×', '', () => { ui.smart.delete(flag); render(); }));
        chips.append(chip);
      }
      box.append(chips);
    }

    return box;
  }

  // ── Controls Bar (Single Event Detail, Penpot Board 02) ──
  function renderEventDetailControls(ev, maps) {
    const box = el('section', 'wb-controls');

    // Compute event-scoped photo/video/status counts
    const evIds = (ev.scenes || []).flatMap(s => s.ids || []);
    const evPhotos = evIds.map(id => maps.photos.get(id)).filter(Boolean);
    const evVideos = evIds.map(id => maps.videos.get(id)).filter(Boolean);
    const keepN = evPhotos.filter(p => photoStatus(p) === 'keep').length + evVideos.filter(v => videoStatus(v) === 'keep').length;
    const discardN = evPhotos.filter(p => photoStatus(p) === 'discard').length + evVideos.filter(v => videoStatus(v) === 'discard').length;
    const holdN = evPhotos.filter(p => photoStatus(p) === 'hold').length + evVideos.filter(v => videoStatus(v) === 'hold').length;

    // Row 1: Back + Title + Seen toggle (left) | Media filter (right)
    const r1 = el('div', 'wb-axis-row');
    const left = el('div', 'wb-detail-head');
    left.append(
      btn('‹ 返回事件列表', 'wb-back-btn', () => {
        ui.eventKey = null;
        ui.similarOnly = false;
        if (ui.media === 'other') ui.media = 'all';
        writeUrl(true);
        render();
      }),
      el('h1', 'wb-folder-title', ev.title),
      el('span', 'wb-reassure', `${fmtDay(ev.day)} · ${(ev.start || '').slice(0, 5)}–${(ev.end || '').slice(0, 5)}`)
    );
    const seenBtn = editBtn(ev.seen ? '已查看 ✓' : '标为已查看',
      'wb-seen-toggle' + (ev.seen ? ' is-seen' : ''), async () => {
        await postJson('event-seen', { key: ev.key, seen: !ev.seen });
        await load(true);
      });
    left.append(seenBtn);
    if (model.grouping?.editable && !ev.clips_only) {
      left.append(editBtn('调整事件', 'wb-btn wb-btn-sm', () => editGrouping(ev, maps)));
    }
    if (model.grouping?.undo) {
      left.append(editBtn('撤销上次分组', 'wb-btn wb-btn-sm', () => saveGrouping({action:'undo', token:model.token})));
    }
    r1.append(left);

    // Same orthogonal media filter scoped to this event!
    if (evPhotos.length > 0 && evVideos.length > 0) {
      const mediaSeg = el('div', 'wb-seg');
      mediaSeg.setAttribute('role', 'group');
      mediaSeg.setAttribute('aria-label', '本事件素材类型');
      for (const [key, label, n] of [
        ['all', '全部', evPhotos.length + evVideos.length],
        ['photos', '照片', evPhotos.length],
        ['videos', '视频', evVideos.length],
      ]) {
        const b = el('button', 'wb-seg-btn');
        b.type = 'button';
        b.dataset.media = key;
        b.setAttribute('aria-pressed', String(ui.media === key));
        b.append(document.createTextNode(label), el('span', 'wb-seg-count', String(n)));
        b.addEventListener('click', () => {
          ui.media = key;
          writeUrl(false);
          render();
        });
        mediaSeg.append(b);
      }
      r1.append(mediaSeg);
    }
    box.append(r1);

    // Row 2: Scoped status pills + Similar-only toggle + Batch + Next Event
    const r2 = el('div', 'wb-audit-row');
    const pills = el('div', 'wb-status-pills');
    for (const [key, cls, label] of [
      ['keep', 'is-keep', `保留 ${keepN}`],
      ['discard', 'is-discard', `待淘汰 ${discardN}`],
      ['hold', 'is-hold', `待复核 ${holdN}`],
    ]) {
      const p = el('button', `wb-pill ${cls}`);
      p.type = 'button';
      p.setAttribute('aria-pressed', String(ui.status === key));
      p.append(el('span', 'wb-dot'), document.createTextNode(label));
      p.addEventListener('click', () => {
        ui.status = ui.status === key ? 'all' : key;
        writeUrl(false);
        render();
      });
      pills.append(p);
    }
    r2.append(pills);

    const tools = el('div', 'wb-tools');
    const simBtn = btn(ui.similarOnly ? '✓ 仅看相似对比' : '仅看相似对比',
      'wb-btn wb-btn-sm' + (ui.similarOnly ? ' wb-btn-primary' : ' wb-btn-subtle'), () => {
        ui.similarOnly = !ui.similarOnly;
        render();
      });
    tools.append(simBtn);

    const evMenu = window.deskMenu('本事件批量');
    evMenu.panel.append(
      editBtn('本事件照片全部保留', '', async () => {
        if (!evPhotos.length) return;
        evMenu.close();
        await postJson('selection_batch', { ids: evPhotos.map(p => p.id), selection: true });
        await load(true);
      }),
      editBtn('本事件照片全部淘汰', '', async () => {
        if (!evPhotos.length) return;
        evMenu.close();
        await postJson('selection_batch', { ids: evPhotos.map(p => p.id), selection: false });
        await load(true);
      }),
      el('div', 'wb-menu-sep'),
      btn('在精选素材库预览本事件', '', () => {
        evMenu.close();
        switchTab('library', ev.key);
      })
    );
    tools.append(evMenu.container);

    // Next Event button
    const events = model.events || [];
    const curIdx = events.findIndex(e => e.key === ev.key);
    if (curIdx >= 0 && events.length > 1) {
      const nextEv = events[(curIdx + 1) % events.length];
      tools.append(btn(`下一事件：${nextEv.title.slice(0, 10)} →`, 'wb-btn wb-btn-sm', () => {
        ui.eventKey = nextEv.key;
        ui.similarOnly = false;
        writeUrl(true);
        render();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }));
    }

    r2.append(tools);
    box.append(r2);

    return box;
  }

  // ── Render: Event Overview Cards (Board 01) ──
  function locateMoment(ev, id) {
    if (ui.eventKey !== ev.key) {
      ui.group = 'events';
      ui.eventKey = ev.key;
      ui.similarOnly = false;
      writeUrl(true);
      render();
    }
    const hit = [...main.querySelectorAll('[data-item-id]')].find(node => node.dataset.itemId === id);
    if (!hit) return showToast('当前筛选隐藏了此素材，请清除筛选。');
    hit.tabIndex = -1;
    hit.focus({ preventScroll: true });
    hit.scrollIntoView({ block: 'center' });
  }

  function sceneIndex(ev, maps, visible = null) {
    const index = el('details', 'wb-scene-index');
    const summary = el('summary');
    index.append(summary);
    const scenes = ev.scenes.map(sc => ({
      sc, ids: (sc.short_id ? [sc.short_id] : sc.ids).filter(id => !visible || visible.has(id))
    })).filter(row => row.ids.length);
    summary.textContent = '浏览 ' + scenes.length + ' 个场景';
    index.hidden = !scenes.length;
    // Avoid building hundreds of thumbnail buttons until the index is opened.
    index.addEventListener('toggle', () => {
      for (const {sc, ids} of scenes) {
        const row = el('div', 'wb-scene-row');
        const name = sc.title || (sc.time || '').slice(0, 5) || '时间待确认';
        const jump = id => locateMoment(ev, id);
        row.append(btn(name + ' · ' + ids.length + ' 项', 'wb-scene-jump', () => jump(ids[0])));
        const moments = el('div', 'wb-moment-list');
        ids.forEach((id, i) => {
          const item = maps.allItems.get(id);
          const link = btn(String(i + 1), 'wb-moment-link', () => jump(id));
          link.title = basename(item?.path) || name;
          link.setAttribute('aria-label', name + ' · 第 ' + (i+1) + ' 项 · ' + link.title);
          const src = photoThumbUrl(maps.photos.get(id));
          if (src) {
            const img = el('img');
            img.loading = 'lazy';
            img.alt = '';
            img.onerror = () => link.replaceChildren(String(i + 1));
            img.src = src;
            link.replaceChildren(img);
          } else if (sc.short_id || maps.videos.has(id)) {
            link.textContent = '▶ ' + (i+1);
          }
          moments.append(link);
        });
        row.append(moments);
        index.append(row);
      }
    }, {once:true});
    return index;
  }

  function dailyRoutes(parent, events, maps) {
    const routed = events.filter(e => e.from_daily?.length);
    if (!routed.length) return;
    const info = el('details', 'wb-scene-index wb-daily-routes');
    const total = routed.reduce((sum,e) => sum + e.from_daily.length, 0);
    info.append(el('summary', '', '随拍去向 · ' + total + ' 项已归入事件'));
    for (const ev of routed) {
      const row = el('div', 'wb-scene-row');
      row.append(btn(ev.title + ' · ' + ev.from_daily.length + ' 项', 'wb-scene-jump',
        () => locateMoment(ev, ev.from_daily[0])));
      const links = el('div', 'wb-moment-list');
      for (const id of ev.from_daily) {
        links.append(btn(basename(maps.allItems.get(id)?.path) || '查看', 'wb-btn wb-btn-sm', () => locateMoment(ev, id)));
      }
      row.append(links);
      info.append(row);
    }
    parent.append(info);
  }

  async function saveGrouping(change, dialog) {
    const result = await postJson('event-edit', change);
    if (!result) return;
    dialog?.close();
    ui.group = 'events';
    ui.smart.clear();
    ui.search = '';
    ui.status = ui.media = 'all';
    ui.similarOnly = false;
    ui.focusItem = result.focus;
    await load(true);
    showToast(change.action === 'undo' ? '已撤销上次分组调整。' : '已调整事件，保留和淘汰选择不变。');
  }

  function editGrouping(ev, maps) {
    const token = model.token;
    const dialog = el('dialog', 'wb-dialog wb-regroup');
    dialog.setAttribute('aria-label', '调整事件');
    const head = el('div', 'wb-dlg-head');
    head.append(el('h2', '', '调整事件 · ' + ev.title), btn('取消', 'wb-btn wb-btn-sm', () => dialog.close()));
    const body = el('div', 'wb-dlg-body');
    const dest = el('select');
    dest.setAttribute('aria-label', '目标事件');
    dest.add(new Option('选择去向…', ''));
    const ids = ev.scenes.flatMap(sc => sc.ids);
    if (ids.length > 1 || ev.daily) dest.add(new Option('单独成事件', 'split'));
    if (!ev.daily) dest.add(new Option('移到当天随拍', 'daily'));
    for (const other of model.events) {
      if (other.day === ev.day && other.key !== ev.key && !other.daily && !other.clips_only) {
        dest.add(new Option('移到 · ' + other.title + '  ' + other.start.slice(0,5), other.key));
      }
    }
    const title = el('input');
    title.type = 'text';
    title.maxLength = 100;
    title.placeholder = '新事件名';
    title.setAttribute('aria-label', '新事件名');
    const selected = new Set();
    const all = editBtn('全选', 'wb-btn wb-btn-sm', () => {
      const check = selected.size !== ids.length;
      for (const input of body.querySelectorAll('input[type=checkbox]')) {
        input.checked = check;
        if (check) selected.add(input.value);
        else selected.delete(input.value);
      }
      update();
    });
    const foot = el('div', 'wb-dlg-foot');
    const message = el('span', 'wb-reassure');
    message.setAttribute('role', 'status');
    const apply = editBtn('移动', 'wb-btn wb-btn-primary', async () => {
      const action = ['split','daily'].includes(dest.value) ? dest.value : selected.size === ids.length ? 'merge' : 'move';
      try {
        await saveGrouping({action, token, source:ev.key, target:dest.value, title:title.value, ids:[...selected]}, dialog);
      } catch (err) {
        message.textContent = err.message;
      }
    });
    function update() {
      const split = dest.value === 'split';
      const full = selected.size === ids.length;
      const invalidSplit = split && full && !ev.daily;
      all.textContent = full ? '取消全选' : '全选';
      title.hidden = !split;
      apply.textContent = split ? '单独成事件' : full ? '合并事件' : '移动所选';
      apply.disabled = !selected.size || !dest.value || invalidSplit || (split && !title.value.trim());
      message.textContent = invalidSplit ? '请至少留一项在原事件。' : '已选 ' + selected.size + ' / ' + ids.length + ' 项';
    }
    dest.onchange = title.oninput = update;
    const picks = el('div', 'wb-picks');
    for (const sc of ev.scenes) {
      if (!sc.ids.length) continue;
      picks.append(el('strong', '', sc.title || sc.time || '时间待确认'));
      for (const id of sc.ids) {
        const item = maps.allItems.get(id);
        const label = el('label');
        const check = el('input');
        check.type = 'checkbox';
        check.value = id;
        check.onchange = () => {
          if (check.checked) selected.add(id);
          else selected.delete(id);
          update();
        };
        label.append(check);
        const src = photoThumbUrl(maps.photos.get(id));
        if (src) {
          const img = el('img');
          img.alt = '';
          img.loading = 'lazy';
          img.src = src;
          label.append(img);
        }
        label.append(el('span', '', basename(item?.path) || item?.name || id));
        picks.append(label);
      }
    }
    body.append(el('span', 'wb-reassure', fmtDay(ev.day) + ' · 全选可合并。关联短片仅随整组移动，原件和选片决定保持不变。'), dest, title, picks);
    foot.append(all, message, apply);
    dialog.append(head, body, foot);
    dialog.onclose = () => dialog.remove();
    document.body.append(dialog);
    update();
    dialog.showModal();
  }

  function renderEventOverview(container, maps) {
    const events = model.events || [];
    if (!events.length) {
      container.append(el('div', 'wb-empty', '此文件夹暂无可展示的事件素材。'));
      return;
    }

    // Group events by day
    const byDay = new Map();
    for (const ev of events) {
      const list = byDay.get(ev.day) || [];
      list.push(ev);
      byDay.set(ev.day, list);
    }

    const totalEvents = events.length;
    const seenEvents = events.filter(e => e.seen).length;
    let firstDay = true;

    for (const [day, dayEvents] of byDay.entries()) {
      const head = el('div', 'wb-day-head');
      head.append(el('h2', '', fmtDay(day)));
      if (firstDay) {
        firstDay = false;
        const pacing = el('div', 'wb-pacing');
        pacing.append(el('span', '', `已查看 ${seenEvents}/${totalEvents} 个事件（可选）`));
        const track = el('div', 'wb-pacing-track');
        const fill = el('div', 'wb-pacing-fill');
        fill.style.width = `${totalEvents ? Math.round((seenEvents / totalEvents) * 100) : 0}%`;
        track.append(fill);
        pacing.append(track);
        head.append(pacing);
      }
      container.append(head);

      dailyRoutes(container, dayEvents, maps);
      const list = el('div', 'wb-event-list');
      for (const ev of dayEvents) {
        const card = el('article', 'wb-event-card');

        // Cover
        const openEvent = () => enterEvent(ev.key);
        const cover = btn('', 'wb-event-cover', openEvent);
        cover.setAttribute('aria-label', '进入事件：' + ev.title);
        const coverPhoto = maps.photos.get(ev.cover);
        const coverVideo = maps.videos.get(ev.cover);
        const videoPoster = coverVideo?.segments?.representative?.poster || coverVideo?.analysis?.frames?.[0]?.file;
        const coverPhotoUrl = photoThumbUrl(coverPhoto);
        if (coverPhotoUrl) {
          const img = el('img');
          img.alt = ev.title;
          img.src = coverPhotoUrl;
          cover.append(img);
        } else if (coverVideo && videoPoster && !coverVideo.preview_unavailable) {
          const img = el('img');
          img.alt = ev.title;
          img.src = base + 'video-asset/' + ev.cover + '/' + videoPoster;
          img.onerror = () => img.remove();
          cover.append(img);
        } else if (ev.cover && coverPhoto && coverPhoto.live_cover_source !== 'unavailable') {
          const img = el('img');
          img.alt = ev.title;
          img.src = base + 'preview/' + ev.cover + (coverPhoto.live_cover_version ? ('?cover=' + encodeURIComponent(coverPhoto.live_cover_version)) : '');
          img.onerror = () => img.remove();
          cover.append(img);
        }
        const mediaParts = [];
        if (ev.photos) mediaParts.push(`${ev.photos} 张照片`);
        if (ev.videos) mediaParts.push(`${ev.videos} 条视频`);
        if (ev.related_count) mediaParts.push(`${ev.related_count} 条关联短片`);
        cover.append(el('span', 'wb-event-cover-meta', mediaParts.join(' · ') || '事件素材'));

        // Body
        const body = el('div', 'wb-event-body');
        const evHead = el('div', 'wb-event-head');
        const heading = el('h3', 'wb-event-title');
        heading.append(btn(ev.title, 'wb-event-title-btn', openEvent));
        evHead.append(heading);
        evHead.append(el('span', 'wb-badge ' + (ev.seen ? 'is-seen' : 'is-unseen'), ev.seen ? '已查看 ✓' : '待查看'));
        if (ev.hold_count > 0) {
          evHead.append(el('span', 'wb-badge is-warn', `${ev.hold_count} 项待复核`));
        }
        body.append(evHead);

        const timeSpan = ev.start ? `${ev.start.slice(0, 5)}–${(ev.end || ev.start).slice(0, 5)}` : '时间待确认';
        const stats = [
          timeSpan,
          ...mediaParts,
          `已保留 ${ev.kept_count} 项`,
          ev.discard_count ? `待淘汰 ${ev.discard_count} 项` : '',
        ].filter(Boolean).join(' · ');
        body.append(el('div', 'wb-event-stats', stats));

        if (ev.summary) {
          body.append(el('p', 'wb-event-summary', ev.summary));
        }

        if (ev.scenes.length > 1 || ev.photos + ev.videos > 1) body.append(sceneIndex(ev, maps));
        const foot = el('div', 'wb-event-foot');
        if (ev.idea && !ev.adjusted) {
          foot.append(el('div', 'wb-ai-idea', `✦ AI 建议：${ev.idea}`));
        } else {
          foot.append(el('span', 'wb-reassure', '点击进入查看本事件照片、视频与相似对比'));
        }
        const acts = el('div', 'wb-event-actions');
        if (ev.kept_count > 0) {
          acts.append(btn(`素材库预览 (${ev.kept_count})`, 'wb-btn wb-btn-sm', () => switchTab('library', ev.key)));
        }
        acts.append(btn('进入查看 →', 'wb-btn wb-btn-sm wb-btn-primary', () => enterEvent(ev.key)));
        foot.append(acts);
        body.append(foot);

        card.append(cover, body);
        list.append(card);
      }
      container.append(list);
    }
  }

  function enterEvent(key) {
    ui.eventKey = key;
    ui.similarOnly = false;
    if (ui.media === 'other') ui.media = 'all';
    writeUrl(true);
    render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // ── Render: Single Event Detail OR Auto-Expanded Event Sections ──
  function renderScenesForEvent(target, ev, maps, { similarOnly = false } = {}) {
    let shown = 0;
    for (const sc of ev.scenes || []) {
      if (sc.short_id) {
        if (ui.media === 'photos' || similarOnly) continue;
        const shortItem = maps.allItems.get(sc.short_id);
        if (!shortItem) continue;
        shown++;
        const card = el('div', 'wb-group-card');
        const head = el('div', 'wb-group-head');
        head.append(el('h3', '', `关联短片 · ${sc.title || basename(shortItem.path)}`));
        head.append(editBtn('标为独立视频', 'wb-btn wb-btn-sm', async () => {
          await postJson('video_kind', { id: shortItem.id, independent: true });
          await load(true);
          showToast('已标为独立视频。');
        }));
        card.append(head);
        if (sc.advice) card.append(el('p', 'wb-scene-advice', sc.advice));
        const vid = el('video');
        vid.controls = true; vid.preload = 'metadata'; vid.style.width = '100%'; vid.style.maxHeight = '320px'; vid.style.borderRadius = '10px';
        card.dataset.itemId = sc.short_id;
        vid.src = base + 'event-preview/' + shortItem.id;
        card.append(vid);
        target.append(card);
        continue;
      }

      const scenePhotos = (sc.ids || [])
        .map(id => maps.photos.get(id))
        .filter(Boolean)
        .filter(p => (ui.media === 'all' || ui.media === 'photos')
          && matchesStatus(photoStatus(p))
          && matchesSmartAndSearch(p, false, maps));

      const sceneVideos = (sc.ids || [])
        .map(id => maps.videos.get(id))
        .filter(Boolean)
        .filter(v => (ui.media === 'all' || ui.media === 'videos')
          && matchesStatus(videoStatus(v))
          && matchesSmartAndSearch(v, true, maps));

      if (similarOnly) {
        const hasDupPhoto = scenePhotos.length > 1 || scenePhotos.some(p => maps.groupedPhotoIds.has(p.id));
        if (!hasDupPhoto) continue;
      }

      if (scenePhotos.length > 0) {
        shown += scenePhotos.length;
        const isGroup = scenePhotos.length > 1 || Boolean(sc.title || sc.advice);
        if (isGroup) {
          const wrap = el('div', 'wb-group-card');
          const head = el('div', 'wb-group-head');
          const left = el('div', 'wb-group-title');
          left.append(
            el('h3', '', sc.title || (scenePhotos.length > 1 ? `相似对比 · ${scenePhotos.length} 张` : '照片')),
            el('span', 'wb-group-meta', (sc.time || '').slice(0, 8))
          );
          const right = el('div', 'wb-group-actions');
          if (scenePhotos.length > 1) {
            const ids = scenePhotos.map(p => p.id);
            const burst = (model.bursts || []).find(b => (b.ids || []).some(id => ids.includes(id)));
            if (burst) {
              right.append(editBtn('下载连拍 GIF', 'wb-btn wb-btn-sm wb-btn-subtle', async () => {
                const res = await postJson('burst_export', { id: burst.id });
                if (res?.path) window.open(base + res.path, '_blank');
              }));
            }
            right.append(
              editBtn('本组全保留', 'wb-btn wb-btn-sm wb-btn-subtle', async () => {
                await postJson('selection_batch', { ids, selection: true });
                await load(true);
              }),
              editBtn('本组全淘汰', 'wb-btn wb-btn-sm wb-btn-subtle', async () => {
                await postJson('selection_batch', { ids, selection: false });
                await load(true);
              })
            );
          }
          head.append(left, right);
          wrap.append(head);
          if (sc.advice) wrap.append(el('p', 'wb-scene-advice', sc.advice));
          const grid = el('div', 'wb-photo-grid');
          scenePhotos.forEach((p, i) => grid.append(renderPhotoCard(p, scenePhotos, i)));
          wrap.append(grid);
          target.append(wrap);
        } else {
          const grid = el('div', 'wb-photo-grid');
          scenePhotos.forEach((p, i) => grid.append(renderPhotoCard(p, scenePhotos, i)));
          target.append(grid);
        }
      }

      if (!similarOnly && sceneVideos.length > 0) {
        shown += sceneVideos.length;
        if (!scenePhotos.length && (sc.title || sc.advice)) {
          const label = el('div', 'wb-group-title');
          label.append(el('h3', '', sc.title || '视频'), el('span', 'wb-group-meta', sc.time));
          target.append(label);
          if (sc.advice) target.append(el('p', 'wb-scene-advice', sc.advice));
        }
        for (const v of sceneVideos) {
          target.append(renderVideoBlock(v));
        }
      }
    }
    return shown;
  }

  function renderEventDetail(container, ev, maps) {
    if (ev.summary || ev.idea) {
      const intro = el('div', 'wb-banner is-info');
      const text = [ev.summary, ev.idea && !ev.adjusted ? `✦ AI 建议：${ev.idea}` : ''].filter(Boolean).join('　·　');
      intro.append(el('span', '', text));
      container.append(intro);
    }
    const shown = renderScenesForEvent(container, ev, maps, { similarOnly: ui.similarOnly });
    if (shown > 1) {
      const visible = new Set([...container.querySelectorAll('[data-item-id]')].map(node => node.dataset.itemId));
      container.prepend(sceneIndex(ev, maps, visible));
    }
    if (shown === 0) {
      container.append(el('div', 'wb-empty', '本事件下没有符合当前筛选条件的素材。'));
    }
  }

  function renderAutoExpandedEvents(container, maps) {
    let totalShown = 0;
    for (const ev of model.events || []) {
      const body = el('div', 'wb-event-section-body');
      const count = renderScenesForEvent(body, ev, maps);
      if (count === 0) continue;
      if (count > 1) {
        const visible = new Set([...body.querySelectorAll('[data-item-id]')].map(node => node.dataset.itemId));
        body.prepend(sceneIndex(ev, maps, visible));
      }
      totalShown += count;
      const section = el('section', 'wb-event-section');
      const head = el('div', 'wb-event-section-head');
      const isCollapsed = ui.collapsed.has(ev.key);
      const h3 = el('h3', '', `${ev.title}`);
      h3.append(
        el('span', 'wb-reassure', `${fmtDay(ev.day)} · 匹配 ${count} 项`),
        el('span', 'wb-badge ' + (ev.seen ? 'is-seen' : 'is-unseen'), ev.seen ? '已查看 ✓' : '待查看')
      );
      const acts = el('div', 'wb-event-actions');
      acts.append(
        btn(isCollapsed ? '展开 ▾' : '收起 ▴', 'wb-btn wb-btn-sm wb-btn-subtle', () => {
          if (isCollapsed) ui.collapsed.delete(ev.key);
          else ui.collapsed.add(ev.key);
          render();
        }),
        btn('进入事件 →', 'wb-btn wb-btn-sm', () => enterEvent(ev.key))
      );
      head.append(h3, acts);
      body.hidden = isCollapsed;
      section.append(head, body);
      container.append(section);
    }
    if (totalShown === 0) {
      container.append(el('div', 'wb-empty', '当前筛选条件下没有匹配的素材。'));
    }
  }

  // ── Render: 相似与重复 Lens (Penpot Board 03) ──
  function renderDuplicates(container, maps) {
    const dup = model.duplicates || {};
    const banner = el('div', 'wb-banner is-info');
    const parts = [];
    if (ui.media !== 'videos') {
      parts.push(`仅显示需对比去重的 ${dup.grouped_photo_count || 0} 张照片（${(dup.photo_groups || []).length} 组） · 其余 ${dup.unique_photo_count || 0} 张无重复默认保留`);
    }
    if (ui.media !== 'photos' && (dup.video_groups || []).length > 0) {
      parts.push(`相似/重复视频 ${(dup.video_groups || []).length} 组`);
    }
    banner.append(
      el('span', '', parts.join('；') || '正在查看相似与重复素材'),
      btn('查看全部按时间 →', 'wb-btn wb-btn-sm wb-btn-subtle', () => {
        ui.group = 'time';
        writeUrl(false);
        render();
      })
    );
    container.append(banner);

    let shown = 0;

    if (ui.media !== 'videos') {
      for (const grp of dup.photo_groups || []) {
        const items = grp.ids
          .map(id => maps.photos.get(id))
          .filter(Boolean)
          .filter(p => matchesStatus(photoStatus(p)) && matchesSmartAndSearch(p, false, maps));
        if (!items.length) continue;
        shown += items.length;

        const card = el('section', 'wb-group-card');
        const head = el('div', 'wb-group-head');
        const left = el('div', 'wb-group-title');
        const kindLabel = grp.kind === 'burst' ? '连拍组' : grp.kind === 'exact' ? '完全重复' : '相似组';
        left.append(el('h3', '', `${kindLabel} ${grp.index} · ${grp.ids.length} 张`));
        if (grp.event) {
          left.append(btn(`所属事件：${grp.event.title} ↗`, 'wb-btn wb-btn-sm wb-btn-subtle', () => enterEvent(grp.event.key)));
        }
        if (grp.time) left.append(el('span', 'wb-group-meta', grp.time));

        const right = el('div', 'wb-group-actions');
        if (grp.burst_id) {
          right.append(editBtn('下载连拍 GIF', 'wb-btn wb-btn-sm wb-btn-subtle', async () => {
            const res = await postJson('burst_export', { id: grp.burst_id });
            if (res?.path) window.open(base + res.path, '_blank');
          }));
        }
        right.append(
          editBtn('本组全保留', 'wb-btn wb-btn-sm wb-btn-subtle', async () => {
            await postJson('selection_batch', { ids: grp.ids, selection: true });
            await load(true);
          }),
          editBtn('本组全淘汰', 'wb-btn wb-btn-sm wb-btn-subtle', async () => {
            await postJson('selection_batch', { ids: grp.ids, selection: false });
            await load(true);
          })
        );
        head.append(left, right);
        card.append(head);

        const grid = el('div', 'wb-photo-grid');
        items.forEach((p, i) => grid.append(renderPhotoCard(p, items, i)));
        card.append(grid);
        container.append(card);
      }
    }

    if (ui.media !== 'photos') {
      for (const grp of dup.video_groups || []) {
        const vids = grp.ids
          .map(id => maps.videos.get(id))
          .filter(Boolean)
          .filter(v => matchesStatus(videoStatus(v)) && matchesSmartAndSearch(v, true, maps));
        if (!vids.length) continue;
        shown += vids.length;

        const card = el('section', 'wb-group-card');
        const head = el('div', 'wb-group-head');
        const left = el('div', 'wb-group-title');
        left.append(el('h3', '', `${grp.label} · ${vids.length} 段`));
        if (grp.event) {
          left.append(btn(`所属事件：${grp.event.title} ↗`, 'wb-btn wb-btn-sm wb-btn-subtle', () => enterEvent(grp.event.key)));
        }
        head.append(left);
        card.append(head);
        for (const v of vids) card.append(renderVideoBlock(v));
        container.append(card);
      }
    }

    if (shown === 0) {
      container.append(el('div', 'wb-empty', dup.total_groups === 0
        ? '没有检测到重复或连拍组，所有素材均为独立画面（默认保留）。'
        : '当前筛选条件下没有匹配的相似/重复素材。'));
    }
  }

  // ── Render: 按时间 Flat Timeline Lens ──
  function renderTimeline(container, maps) {
    const entries = [];
    if (ui.media !== 'videos') {
      for (const p of maps.photos.values()) {
        if (!matchesStatus(photoStatus(p)) || !matchesSmartAndSearch(p, false, maps)) continue;
        const stamp = p.recorded_at || p.display_time || '';
        const day = stamp.slice(0, 10).replace(/:/g, '-') || '时间待确认';
        entries.push({ isVideo: false, item: p, day, sort: stamp || '9999' });
      }
    }
    if (ui.media !== 'photos') {
      const screenSet = new Set(model.extras?.screen || []);
      for (const v of maps.videos.values()) {
        if (screenSet.has(v.id) && ![...ui.smart].some(k => k.startsWith('sound_'))) continue;
        if (!matchesStatus(videoStatus(v)) || !matchesSmartAndSearch(v, true, maps)) continue;
        const stamp = v.recorded_at || '';
        const day = stamp.slice(0, 10) || '时间待确认';
        entries.push({ isVideo: true, item: v, day, sort: stamp || '9999' });
      }
    }
    entries.sort((a, b) => a.sort.localeCompare(b.sort));
    if (!entries.length) {
      container.append(el('div', 'wb-empty', '没有符合当前筛选条件的照片或视频。'));
      return;
    }

    const byDay = new Map();
    for (const e of entries) {
      const list = byDay.get(e.day) || [];
      list.push(e);
      byDay.set(e.day, list);
    }

    for (const [day, dayEntries] of byDay.entries()) {
      const head = el('div', 'wb-day-head');
      head.append(el('h2', '', `${fmtDay(day)} · ${dayEntries.length} 项`));
      container.append(head);

      const dayPhotos = dayEntries.filter(e => !e.isVideo).map(e => e.item);
      if (dayPhotos.length > 0) {
        const grid = el('div', 'wb-photo-grid');
        dayPhotos.forEach((p, i) => grid.append(renderPhotoCard(p, dayPhotos, i)));
        container.append(grid);
      }
      for (const e of dayEntries.filter(x => x.isVideo)) {
        container.append(renderVideoBlock(e.item));
      }
    }
  }

  // ── Render: 其他 (Unverified Clips + Screenshots + Screen Recordings) ──
  function renderOtherTray(container, maps) {
    const extras = model.extras || {};
    const unverifiedIds = extras.video_unverified || [];
    const screenshotIds = extras.screenshot || [];
    const screenIds = extras.screen || [];

    let any = false;

    // 1. Unverified clips — inline 标为独立视频 + 设置事件归属 side-by-side!
    if (unverifiedIds.length > 0) {
      any = true;
      const head = el('div', 'wb-day-head');
      const pending = model.coverage?.awaiting_confirmation ?? model.coverage?.pending;
      head.append(el('h2', '', `短片 (${unverifiedIds.length})` + (pending ? ` · ${pending} 条待确认` : '')),
        el('span', 'wb-reassure', '默认保留在原位；你可以直接标为独立视频，或指定所属事件'));
      container.append(head);

      const grid = el('div', 'wb-other-grid');
      for (const id of unverifiedIds) {
        const item = maps.allItems.get(id);
        if (!item) continue;
        const card = el('article', 'wb-other-card');
        const mediaBox = el('div', 'wb-other-media');
        const hasStream = item.video_metadata?.has_video_stream;
        if (hasStream) {
          const vid = el('video');
          vid.controls = true; vid.preload = 'metadata';
          vid.src = base + 'event-preview/' + id;
          mediaBox.append(vid);
        } else {
          mediaBox.append(el('span', 'wb-reassure', '无可播放视频轨'));
        }
        card.append(
          mediaBox,
          el('strong', '', basename(item.path)),
          el('p', 'wb-photo-reason', model.clip_reasons?.[id] || item.reason || '未确认视频类型，保留在原位')
        );

        const acts = el('div', 'wb-other-actions');
        if (hasStream) {
          acts.append(editBtn('标为独立视频', 'wb-btn wb-btn-sm wb-btn-primary', async () => {
            await postJson('video_kind', { id, independent: true });
            await load(true);
            showToast(`已将「${basename(item.path)}」标为独立视频。`);
          }));
        }

        // Inline event assignment if assignable
        const day = model.assignable?.[id];
        if (model.can_assign && day && model.clip_holds?.[id]) {
          const sameDayEvents = (model.events || []).filter(e => e.day === day);
          const sel = el('select');
          sel.dataset.folderWrite = '';
          sel.setAttribute('aria-label', '设置事件归属');
          sel.add(new Option('设置事件归属…', ''));
          for (const ev of sameDayEvents) sel.add(new Option(`归入：${ev.title}`, 'link:' + ev.key));
          sel.add(new Option('保持独立（不关联）', 'keep'));
          sel.addEventListener('change', async () => {
            const val = sel.value;
            if (!val) return;
            const payload = val === 'keep'
              ? { id, action: 'keep', token: model.token }
              : { id, action: 'link', event: val.slice(5), token: model.token };
            try {
              await postJson('event-clip', payload);
              await load(true);
              showToast('已更新短片事件归属。');
            } catch (err) {
              sel.value = '';
              showToast(err?.message || '操作未保存，请刷新重试。');
            }
          });
          acts.append(sel);
        } else if (hasStream) {
          acts.append(el('span', 'wb-reassure', '重新运行智能筛选 (1) 即可自动按事件与相似分组'));
        }
        card.append(acts);
        grid.append(card);
      }
      container.append(grid);
    }

    // 2. Screenshots
    if (screenshotIds.length > 0) {
      any = true;
      const head = el('div', 'wb-day-head');
      head.append(el('h2', '', `截图 (${screenshotIds.length})`),
        el('span', 'wb-reassure', '默认留在原位；清理时可勾选整理到根目录「截图与录屏」'));
      container.append(head);

      const grid = el('div', 'wb-other-grid');
      for (const id of screenshotIds) {
        const item = maps.allItems.get(id);
        if (!item) continue;
        const card = el('article', 'wb-other-card');
        const mediaBox = el('div', 'wb-other-media');
        if (item.preview) {
          const img = el('img');
          img.loading = 'lazy'; img.src = base + 'preview/' + id; img.alt = basename(item.path);
          mediaBox.append(img);
        }
        card.append(mediaBox, el('strong', '', basename(item.path)),
          el('span', 'wb-reassure', `${item.display_time || ''} · ${fmtBytes(item.size)}`));
        grid.append(card);
      }
      container.append(grid);
    }

    // 3. Screen Recordings
    if (screenIds.length > 0) {
      any = true;
      const head = el('div', 'wb-day-head');
      head.append(el('h2', '', `录屏 (${screenIds.length})`),
        el('span', 'wb-reassure', '默认留在原位；清理时可勾选整理到根目录「截图与录屏」'));
      container.append(head);

      const grid = el('div', 'wb-other-grid');
      for (const id of screenIds) {
        const item = maps.allItems.get(id);
        if (!item) continue;
        const card = el('article', 'wb-other-card');
        const mediaBox = el('div', 'wb-other-media');
        const vid = el('video');
        vid.controls = true; vid.preload = 'metadata'; vid.src = base + 'event-preview/' + id;
        mediaBox.append(vid);
        card.append(mediaBox, el('strong', '', basename(item.path)),
          el('span', 'wb-reassure', `${item.display_time || ''} · ${fmtBytes(item.size)}`));
        grid.append(card);
      }
      container.append(grid);
    }

    if (!any) {
      container.append(el('div', 'wb-empty', '没有截图、录屏或待确认短片。'));
    }
  }

  // ── Content Dispatcher (Curate Tab) ──
  function renderContent(maps) {
    // A matching scene takes precedence over the same phrase in its parent summary.
    const query = norm(ui.search);
    maps.sceneMatches = new Set(query ? (model.events || []).filter(ev =>
      ev.scenes.some(sc => sc.ids.length && norm(sc.title).includes(query))) : []);
    window.eventVideo?.setSearch(ui.search);
    let contentSlot = document.querySelector('#wb-content');
    if (!contentSlot) {
      contentSlot = el('div');
      contentSlot.id = 'wb-content';
      main.append(contentSlot);
    }
    contentSlot.replaceChildren();

    if (ui.eventKey) {
      const ev = (model.events || []).find(e => e.key === ui.eventKey);
      if (ev) {
        renderEventDetail(contentSlot, ev, maps);
        return;
      }
      ui.eventKey = null;
    }

    if (ui.media === 'other') {
      renderOtherTray(contentSlot, maps);
      return;
    }

    if (ui.group === 'duplicates') {
      renderDuplicates(contentSlot, maps);
      return;
    }

    if (ui.group === 'time') {
      renderTimeline(contentSlot, maps);
      return;
    }

    // group === 'events': Overview vs Smart Auto-Expand!
    const events = model.events || [];
    const filtered = ui.media !== 'all' || ui.status !== 'all' || Boolean(ui.search.trim()) || ui.smart.size > 0;
    if (model.grouping && !model.grouping.curated && events.length) {
      contentSlot.append(el('p', 'wb-reassure', '当前按时间和地点预分组，智能筛选后按活动整理。'));
    }
    if (!filtered && events.length === 1) dailyRoutes(contentSlot, events, maps);
    if (!filtered && events.length >= 2) {
      renderEventOverview(contentSlot, maps);
    } else {
      renderAutoExpandedEvents(contentSlot, maps);
    }
  }

  // ── Full Render ──
  function render() {
    syncHeader();
    syncPass();
    renderFooter();
    if (!model) return;
    if (model.scan_issue) {
      window.v2Library?.unmount();
      const issue = model.scan_issue;
      main.replaceChildren(el('div', 'wb-empty', window.reviewUsage?.t(issue.zh, issue.en) || issue.zh));
      return;
    }

    if (ui.tab === 'library') {
      window.v2Library?.mount(main, {
        focus: ui.focusLib,
        onCount(n) { libCountEl.textContent = String(n); },
      });
      return;
    }

    window.v2Library?.unmount();

    if (model.status === 'scanning') {
      const done = model.initial_scan?.done ?? model.done ?? 0;
      const total = model.initial_scan?.total ?? model.total ?? 0;
      main.replaceChildren(el('div', 'wb-loading', total ? `正在建立素材清单（${done} / ${total}）…` : '正在扫描文件夹…'));
      setTimeout(() => load(true), 1200);
      return;
    }
    if (model.status === 'not_started') {
      main.replaceChildren(el('div', 'wb-empty', '当前文件夹尚未建立素材清单。请从终端或对话启动选片台。'));
      return;
    }

    // Sync embedded next-video.js state
    if (window.eventVideo && model.video) {
      window.eventVideo.setState(model.video);
    }

    // Normalize media filter if that media bucket is now empty
    const c = model.counts || {};
    if ((ui.media === 'videos' && !c.videos) || (ui.media === 'other' && !c.other) || (ui.media === 'photos' && !c.photos)) {
      ui.media = 'all';
    }

    const maps = itemMaps();
    main.replaceChildren();

    if (model.v1_guard) {
      const warn = el('div', 'wb-banner is-warn');
      warn.append(el('strong', '', '检测到旧版 v1 未完成归档：'), el('span', '', model.v1_guard));
      main.append(warn);
    }

    const sound = model.audio;
    if (!ui.eventKey && sound && !window.soundPanel.label(sound) &&
        (sound.videos.total || sound.live.total) && !sound.videos.subtitles && !sound.dismissed) {
      let dismissed = false;
      try { dismissed = sessionStorage.getItem('sound-hint') === 'hide'; } catch {}
      if (!dismissed) {
        const hint = el('aside', 'wb-banner wb-audio-actions');
        hint.append(el('span', '', '想找回一句话或一阵笑声？可选装本机声音识别。'),
          btn('了解声音能力', 'wb-btn wb-btn-sm', openAudioModal),
          btn('不再提示', 'wb-btn wb-btn-sm', () => {
            try { sessionStorage.setItem('sound-hint', 'hide'); } catch {}
            sound.dismissed = true;
            hint.remove();
          }));
        main.append(hint);
      }
    }

    if (ui.eventKey) {
      const ev = (model.events || []).find(e => e.key === ui.eventKey);
      if (ev) {
        main.append(renderEventDetailControls(ev, maps));
      } else {
        ui.eventKey = null;
        main.append(renderFolderControls(maps));
      }
    } else {
      main.append(renderFolderControls(maps));
    }

    renderContent(maps);
  }

  const tabScroll = {curate:0, library:0};
  function switchTab(nextTab, focusEventKey = null) {
    tabScroll[ui.tab] = scrollY;
    ui.tab = nextTab;
    ui.focusLib = nextTab === 'library' ? focusEventKey : null;
    writeUrl(true);
    render();
    requestAnimationFrame(() => window.scrollTo(0, focusEventKey ? 0 : tabScroll[nextTab]));
    watchRun();
  }

  function followCurating(run) {
    if (!run || ui.tab === 'library') return;
    if (!busy && !(window.eventVideo?.busy?.())) {
      location.replace(base + '?curating=' + encodeURIComponent(run));
    }
  }

  function previewButtons(close = () => {}) {
    const make = (label, audio) => editBtn(label, 'wb-btn wb-btn-sm', async () => {
      close();
      const request = {revision:model.video.revision, audio};
      if (window.eventActivity) return updateVideoPreviews(null, request);
      const job = await postJson('video/begin', request);
      if (job?.changed) return load(false);
      if (job) showToast('已开始在后台准备视频预览。');
      setTimeout(() => load(true), 2500);
    });
    const buttons = [make('生成本地预览', false)];
    if (model.audio?.enabled && model.audio.speech_ready && model.audio.media_ready) buttons.unshift(make('生成预览并转写对白', true));
    return buttons;
  }

  async function updateVideoPreviews(initial, request = null) {
    if (updatingPreviews || !window.eventActivity) return;
    updatingPreviews = true;
    footer.hidden = true;
    window.scrollTo(0, 0);
    const panel = el('section', 'panel video-preparing');
    const line = el('div', 'vp-line');
    const label = el('h2', '', '正在准备视频预览…');
    const count = el('strong', '', '');
    const meter = el('progress');
    meter.setAttribute('aria-label', '视频预览进度');
    const note = el('p', 'wb-reassure', '');
    line.append(label, count);
    panel.append(line, meter, note);
    const activity = window.eventActivity(main, panel);
    const live = () => updatingPreviews && panel.isConnected;

    const showProblem = (msg) => {
      activity.progress(null, '预览更新暂停', { mode: 'hold' });
      label.textContent = '预览更新暂停';
      note.textContent = msg;
      panel.append(btn('重试', 'wb-btn wb-btn-primary', () => {
        panel.lastChild?.remove();
        if (request) begin();
        else { updatingPreviews = false; main.classList.remove('ac-root'); load(false); }
      }));
    };

    const poll = async () => {
      if (!live()) return;
      try {
        const res = await fetch(base + 'video-progress', { cache: 'no-store' });
        const p = await res.json();
        if (live()) paint(p);
      } catch {
        if (!live()) return;
        activity.progress(null, '等待连接本机选片台', { mode: 'hold' });
        note.textContent = '正在重新连接本机…';
        setTimeout(poll, 1800);
      }
    };

    const paint = (p) => {
      if (p.kind === 'audio-fill') {
        updatingPreviews = false;
        main.classList.remove('ac-root');
        return load(true);
      }
      const waiting = activity.progress(p.inspecting, p.label || '正在生成播放预览', {
        clip: p.clip, now: p.now,
        mode: p.phase === 'sound' ? 'sound' : 'film',
        done: p.done, total: p.total,
      });
      activity.refresh();
      if (!p.active) {
        if (p.error) return showProblem(p.error);
        label.textContent = p.phase === 'sound' ? '声音分析已结束' : '预览已就绪';
        if (p.notice) showToast(p.notice);
        activity.complete((id) => {
          if (!live()) return;
          updatingPreviews = false;
          main.classList.remove('ac-root');
          if (id) ui.focusItem = id;
          load(false).then(() => {
            if (p.phase === 'sound' && !id && !updatingPreviews) openAudioModal();
          });
        });
        return;
      }
      label.textContent = p.label || '正在准备视频';
      count.textContent = p.total ? `${p.done} / ${p.total}` : '';
      if (p.total) { meter.max = p.total; meter.value = p.done; }
      const eta = !waiting && p.remaining > 0 ? `本步还需约 ${Math.ceil(p.remaining / 60)} 分钟。` : '';
      note.textContent = eta + '可先浏览照片和已就绪的视频。已保存的选择会保留。';
      setTimeout(poll, p.total ? 1300 : 350);
    };

    const begin = async () => {
      label.textContent = '正在检查视频预览…';
      note.textContent = '';
      try {
        const p = await postJson('video/begin', request || {});
        if (live() && p?.changed) {
          updatingPreviews = false;
          main.classList.remove('ac-root');
          showToast('素材已更新，请重新选择预览方式。');
          return load(false);
        }
        if (live() && p) paint(p);
        else if (live()) showProblem('请等待上一项操作完成后重试。');
      } catch {
        const p = await fetch(base + 'video-progress', { cache: 'no-store' }).then(r => r.json()).catch(() => null);
        if (!live()) return;
        if (p?.active) paint(p);
        else showProblem('暂时无法更新视频预览，已保存的选择仍然有效。');
      }
    };

    if (initial?.active) {
      paint(initial);
    } else {
      activity.progress(null, '正在连接本机任务…', { mode: 'film' });
      activity.refresh();
      await begin();
    }
  }

  async function load(silent = false) {
    if (updatingPreviews) return;
    const ticket = ++modelVersion;
    if (!silent && !model) {
      main.replaceChildren(el('div', 'wb-loading', '正在读取统一选片台…'));
    }
    try {
      const res = await fetch(base + 'workbench', { cache: 'no-store' });
      const data = await res.json();
      if (ticket !== modelVersion) return;
      if (!res.ok) throw new Error(data.error || '暂时无法读取工作台。');
      if (data.curating && ui.tab !== 'library') {
        followCurating(data.curating);
        return;
      }
      if (data.initial_scan && ui.tab !== 'library') {
        location.replace(base);
        return;
      }
      if (data.video?.preparation?.active && data.video.preparation.kind !== 'audio-fill' && ui.tab !== 'library' && window.eventActivity) {
        model = data;
        syncHeader();
        updateVideoPreviews(data.video.preparation);
        return;
      }
      model = data;
      usageRefreshes = 0;
      // Handle item focus handoff from live analysis preview (?tab=curate&focus=<item_id>)
      let scrollTarget = null;
      if (ui.tab === 'curate' && ui.focusItem) {
        scrollTarget = ui.focusItem;
        ui.focusItem = null;
        const ev = (model.events || []).find(e =>
          (e.scenes || []).some(sc => (sc.ids || []).includes(scrollTarget) || sc.short_id === scrollTarget)
        );
        if (ev) {
          ui.eventKey = ev.key;
          ui.media = 'all';
          writeUrl(false);
        }
      }
      render();
      if (scrollTarget && /^[a-f0-9]{20}$/.test(scrollTarget)) {
        requestAnimationFrame(() => {
          const hit = main.querySelector(`[data-item-id="${scrollTarget}"], [data-feedback-id="${scrollTarget}"]`);
          if (hit) { hit.tabIndex = -1; hit.focus({preventScroll:true}); }
          hit?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        });
      }
    } catch (err) {
      if (ticket !== modelVersion) return;
      if (model) return showToast('暂时无法刷新，现有选片已保留。');
      main.replaceChildren(el('div', 'wb-empty', err.message), btn('重新连接', 'wb-btn', () => load()));
      setTimeout(() => { if (!model && ticket === modelVersion) load(true); }, 2500);
    }
  }

  // The server token in base identifies a single folder, including when basenames
  // match. Keep the job in this document, never in a tab component or shared storage.
  let uncertain = false, refreshing = false, starting = false;
  let watchTimer, revision = 0;
  const locked = () => !!(uncertain || model?.audio_job?.active);
  const drawPass = window.createAudioPass({
    start: () => startAudio(), settings: openAudioModal, reconnect: watchRun,
    browse: () => {
      const target = main.querySelector('.lib-list, #wb-content, .wb-photo-card, .video-row') || main;
      const header = document.querySelector('.wb-header');
      window.scrollBy(0, target.getBoundingClientRect().top - header.getBoundingClientRect().bottom - 12);
    }
  });
  document.addEventListener('folder-access', () => {
    refreshVerification();
    renderFooter();
  });
  function syncPass() {
    const prep = model?.video?.preparation;
    const otherRun = model?.curating || (prep?.active && prep.kind !== 'audio-fill');
    drawPass(otherRun ? null : model?.audio, model?.audio_job, uncertain, refreshing, starting);
  }
  async function startAudio(dialog) {
    if (starting || locked() || refreshing) return;
    if (busy || window.eventVideo?.busy?.()) {
      showToast('正在保存，请稍后重试。');
      return;
    }
    starting = true;
    modelVersion++;
    revision++;
    syncPass();
    try {
      const job = await postJson('audio-fill');
      if (job?.kind !== 'audio-fill' || !job.job) throw Error();
      model.audio_job = job;
      dialog?.close();
    } catch (error) {
      // A lost acknowledgement may mean the job was accepted. Never replay the POST.
      if (error.rejected) {
        if (dialog) dialog.querySelector('[role=status]').textContent = error.message;
        else showToast(error.message);
      } else {
        uncertain = true;
        dialog?.close();
      }
    } finally {
      starting = false;
      syncPass();
      document.dispatchEvent(new Event('audio-result'));
      watchRun();
    }
  }

  // Update coverage in place. Do not unmount a player, close a detail view or
  // reset a search when a job finishes in the background.
  function refreshResults(data) {
    model = data;
    refreshVerification();
    refreshUsage();
    syncHeader();
    window.eventVideo?.setState(data.video);
    document.dispatchEvent(new Event('audio-result'));
    const refresh = () => {
      if (data !== model) return;
      const viewer = document.querySelector('dialog[open]');
      if (viewer) {
        viewer.addEventListener('close', refresh, {once:true});
        return;
      }
      if (ui.tab === 'library') return window.v2Library.reload();
      const playing = [...main.querySelectorAll('video')].find(video => !video.paused);
      if (playing) {
        playing.addEventListener('ended', refresh, {once:true});
        return;
      }
      const y = scrollY;
      renderContent(itemMaps());
      window.scrollTo(0, y);
    };
    refresh();
  }

  let usageRefreshes = 0;
  async function watchRun() {
    clearTimeout(watchTimer);
    const ticket = ++revision;
    try {
      if (!model || starting || updatingPreviews || document.hidden) return;
      const res = await fetch(base + 'event-run', {cache:'no-store', signal:AbortSignal.timeout(9000)});
      if (!res.ok) throw Error();
      const {run, preview, audio_job: job} = await res.json();
      if (ticket !== revision) return;
      if (job !== null && (!job?.job || job.kind !== 'audio-fill' || typeof job.active !== 'boolean')) throw Error();
      const prior = model.audio_job;
      const changed = prior?.job !== job?.job || !!prior?.active !== !!job?.active;
      if (changed) modelVersion++;
      if (job?.active && model.audio) model.audio.enabled = true;
      const wasUncertain = uncertain;
      uncertain = false;
      model.audio_job = job;
      refreshing = !job?.active && (refreshing || changed || wasUncertain);
      syncPass();
      if (changed || wasUncertain) document.dispatchEvent(new Event('audio-result'));
      if (job?.active) {
        if (wasUncertain && ui.tab === 'library' && !document.querySelector('dialog[open]')) window.v2Library.reload();
        return;
      }
      if (run) return followCurating(run);
      // Codex publishes command completion after the final submit returns.
      // Only update the numbers, preserving focus, disclosure and edits.
      if (!refreshing && model.review_summary?.usage?.collecting && usageRefreshes++ < 35) {
        const active = model;
        const result = await fetch(base + 'review-help', { cache: 'no-store', signal: AbortSignal.timeout(5000) });
        if (!result.ok) return;
        const receipt = await result.json();
        if (active === model && ticket === revision && receipt.run === active.report?.run) {
          active.review_summary.usage = receipt.review_summary?.usage;
          refreshUsage();
        }
      }
      if (refreshing) {
        const version = ++modelVersion;
        const response = await fetch(base + 'workbench', {cache:'no-store', signal:AbortSignal.timeout(60000)});
        if (!response.ok) throw Error();
        const data = await response.json();
        if (ticket !== revision || version !== modelVersion) return;
        refreshing = false;
        refreshResults(data);
        syncPass();
      } else if (preview && ui.tab !== 'library' && !busy && !window.eventVideo?.busy?.() && !document.querySelector('dialog[open]')) {
        load(true);
      }
    } catch {
      if (ticket !== revision || !locked()) return;
      uncertain = true;
      syncPass();
      document.dispatchEvent(new Event('audio-result'));
    } finally {
      if (ticket === revision) watchTimer = setTimeout(watchRun, locked() ? 1100 : 1800);
    }
  }
  watchTimer = setTimeout(watchRun, 1800);

  // Wire primary tabs & header controls
  for (const b of tabButtons) {
    b.addEventListener('click', () => switchTab(b.dataset.tab));
  }
  window.eventSoundSettings = openAudioModal;
  audioBtn.addEventListener('click', openAudioModal);
  window.addEventListener('focus', async () => {
    watchRun();
    if (locked() || refreshing || !model?.audio || updatingPreviews || busy || document.querySelector('dialog[open]')) return;
    try {
      const res = await fetch(base + 'audio-status', {cache:'no-store'});
      if (!res.ok) return;
      const fresh = await res.json();
      if (!locked() && !refreshing && Object.keys(fresh).some(k => fresh[k] !== model.audio[k]) && !document.querySelector('dialog[open]')) load(true);
    } catch { /* The next visit to the panel provides retry guidance. */ }
  });

  // Hook for next-video.js embedded mutations
  window.eventReload = () => load(true);
  window.addEventListener('popstate', () => { readUrl(); render(); watchRun(); });
  window.addEventListener('pageshow', (e) => { if (e.persisted) watchRun(); });
  window.addEventListener('online', watchRun);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) watchRun();
    if (!locked() && !refreshing && !document.hidden && !updatingPreviews && !busy && !(window.eventVideo?.busy?.()) && !document.querySelector('dialog[open]')) {
      load(true);
    }
  });

  readUrl();
  load(false);
})();
