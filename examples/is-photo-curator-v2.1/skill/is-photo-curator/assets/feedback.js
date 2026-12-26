(() => {
  'use strict';
  const main = document.querySelector('#app');
  const header = document.querySelector('body > header');
  const base = location.pathname;
  const videoView = new URLSearchParams(location.search).get('video') === '1';
  const fields = {media:'整份素材', reason:'AI 判断理由', recommendation:'去留建议', representative:'代表片段', highlight:'高光时刻'};
  const fieldLabel = key => fields[key] || '值得留下 · ' + key.slice('discovery:'.length);
  const tags = {accurate:'判断准确', love:'特别喜欢', incorrect:'判断不准', missed:'漏选了', timing:'调整区间', prefer:'更喜欢这个', other:'自由评论'};
  const statuses = {open:'待处理', needs_review:'待我验证', blocked:'需补充', resolved:'已解决'};
  const node = (tag, cls = '', text = '') => {
    const element = document.createElement(tag);
    element.className = cls;
    element.textContent = text;
    return element;
  };
  const button = (label, onClick, cls) => {
    const element = node('button', cls, label);
    element.type = 'button';
    element.onclick = onClick;
    return element;
  };
  const select = (name, choices) => {
    const el = node('select');
    el.setAttribute('aria-label', name);
    for (const [key, label] of choices) el.add(new Option(label, key));
    return el;
  };
  const stamp = time => {
    const ms = Math.round(time * 1000);
    return String(Math.floor(ms / 60000)).padStart(2, '0') + ':' +
      String(Math.floor(ms / 1000) % 60).padStart(2, '0') + '.' + String(ms % 1000).padStart(3, '0');
  };
  function caption(thread) {
    const {at, end, x} = thread.anchor;
    const interval = at == null ? '' : stamp(at) + (end == null ? '' : ' – ' + stamp(end));
    return [fieldLabel(thread.field), interval, x != null && '画面标记'].filter(Boolean).join(' · ');
  }

  const lockedText = 'AI 筛选尚未完成核验，反馈暂时只读。';
  const statusText = t => t.locked ? '暂时只读' : t.stale ? '需重新定位' : statuses[t.status];
  let items = [], targets = new Map(), active = false, picker, pending = false, requestId = 0, locked = false;
  const panel = node('dialog', 'fb-dialog');
  panel.setAttribute('aria-labelledby', 'fb-title');
  const toolbar = node('div', 'fb-toolbar');
  const menu = deskMenu('反馈');
  const modeBtn = button('批注', () => setMode(!active), 'fb-mode');
  modeBtn.setAttribute('aria-pressed', 'false');
  modeBtn.setAttribute('aria-label', '批注');
  modeBtn.setAttribute('aria-keyshortcuts', 'C');
  modeBtn.title = '切换批注模式 (C)';
  modeBtn.append(node('kbd', '', 'C'));
  const inboxBtn = button('反馈 Beta', () => { closeDeskMenus(null); inbox(); }, 'fb-inbox');
  const hint = node('div', 'fb-hint', '点击素材或 AI 判断写批注');
  hint.append(button('退出批注', () => setMode(false)));
  const diagnostics = button('导出诊断', () => { closeDeskMenus(null); window.pcDiagnostics.download(); }, 'fb-diagnostics');
  diagnostics.title = '下载本机的步骤、用时和错误代码，不含照片、文件名或对话。';
  menu.panel.append(modeBtn,inboxBtn,diagnostics);
  toolbar.append(menu.container, hint);
  const utilsSlot = header.querySelector('.wb-utils');
  if (utilsSlot) utilsSlot.insertBefore(toolbar, utilsSlot.querySelector('#rh-open'));
  else header.append(toolbar);
  const alert = node('div', 'fb-alert');
  alert.setAttribute('role', 'status');
  document.body.append(panel, alert);
  let alertTimer;
  function notify(message) {
    clearTimeout(alertTimer);
    alert.textContent = message;
    alertTimer = setTimeout(() => alert.replaceChildren(), 4200);
  }

  const folderLocked = () => document.body.hasAttribute('data-audio-locked');
  document.addEventListener('folder-access', decorate);
  async function sync(change) {
    if (change && folderLocked()) return notify('正在分析声音，本文件夹暂时只读。');
    if (pending) return;
    const id = ++requestId;
    pending = !!change;
    if (pending) panel.setAttribute('aria-busy', 'true');
    try {
      const response = await fetch(base + 'feedback', change ? {
        method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(change),
      } : {cache:'no-store'});
      const result = await response.json();
      if (!response.ok) throw Error(result.error || '反馈未保存，请刷新后重试。');
      if (id !== requestId) return;
      if (!Array.isArray(result.items) || !Array.isArray(result.targets) ||
          result.targets.some(t => !t?.id || !t.fields || !t.token) ||
          result.items.some(t => !t?.id || !t.media_id || !statuses[t.status] || !t.anchor)) {
        throw Error('反馈记录不完整，请刷新后重试。');
      }
      locked = !!result.locked;
      items = result.items;
      targets = new Map(result.targets.map(target => [target.id, target]));
      decorate();
      return true;
    } catch (e) {
      if (id !== requestId) return;
      const error = panel.querySelector('.fb-error');
      const message = e instanceof SyntaxError ? '暂时无法读取反馈，请刷新工作台。' : e.message;
      if (error && panel.open) error.textContent = message;
      else notify(message);
    } finally {
      if (id === requestId) {
        pending = false;
        panel.removeAttribute('aria-busy');
      }
    }
  }

  const cards = () => main.querySelectorAll('[data-feedback-id]');
  function lockNote(parent, before = null) {
    if (!parent) return;
    const count = items.filter(t => t.status !== 'resolved').length;
    parent.querySelector('.fb-lock-note')?.remove();
    if (count) parent.insertBefore(node('p', 'fb-lock-note',
      locked ? lockedText : '还有 ' + count + ' 条反馈未解决，可随时在对话中说「处理工作台反馈」。'), before);
  }
  function warnMixed() {
    const dialog = document.querySelector('dialog.mixed-confirm');
    if (dialog) lockNote(dialog, dialog.querySelector('.bar'));
  }
  new MutationObserver(warnMixed).observe(document.body, {childList:true});
  function decorate() {
    const count = items.filter(t => t.status !== 'resolved').length;
    menu.trigger.textContent = count ? '反馈 · ' + count + ' ▾' : '反馈 ▾';
    inboxBtn.textContent = '查看反馈 Beta' + (count?' · '+count:'');
    modeBtn.disabled = folderLocked() || locked || (!targets.size && !cards().length);
    if ((locked || folderLocked()) && active) setMode(false);
    const controls = main.querySelector('.actions button.primary, .video-controls button.primary')?.parentElement;
    lockNote(controls);
    warnMixed();
    const byId = new Map();
    for (const t of items) {
      if (t.stale) continue;
      if (!byId.has(t.media_id)) byId.set(t.media_id, []);
      byId.get(t.media_id).push(t);
    }
    for (const card of cards()) {
      const id = card.dataset.feedbackId;
      const target = targets.get(id);
      const comments = byId.get(id) || [];
      card.querySelector('.fb-card')?.remove();
      card.classList.toggle('fb-eligible', !!target);
      if (!target || (!active && !comments.length)) continue;
      const actions = node('div', 'fb-card');
      if (active) actions.append(button('写批注', () => compose(target, card), 'fb-write'));
      if (comments.length) {
        const pin = button(comments.length + ' 条反馈', () => inbox(id), 'fb-pin');
        if (comments.some(t => t.status !== 'resolved')) pin.classList.add('fb-dot');
        actions.append(pin);
      }
      card.querySelector('.meta, .video-meta').prepend(actions);
    }
    for (const el of main.querySelectorAll('.actions, .video-controls > :last-child, .grouphead .bar, .fb-eligible .meta select')) {
      if (active && !el.inert) { el.inert = true; el.classList.add('fb-muted'); }
      else if (!active && el.classList.contains('fb-muted')) { el.inert = false; el.classList.remove('fb-muted'); }
    }
    const id = location.hash.slice(1);
    if (id.startsWith('feedback-') && id !== 'feedback-box') {
      const found = Array.from(cards()).find(c => 'feedback-' + c.dataset.feedbackId === id);
      if (found) { clearHash(); focusCard(found); }
    }
  }
  function setMode(value) {
    closeDeskMenus(null);
    active = value;
    modeBtn.setAttribute('aria-pressed', String(active));
    document.body.classList.toggle('fb-active', active);
    decorate();
    if (active) sync();
  }
  document.addEventListener('keydown', e => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.isComposing || e.repeat ||
        e.target.closest('input, textarea, select, [contenteditable]') || document.querySelector('dialog[open]')) return;
    if (e.key.toLowerCase() === 'c' && !modeBtn.disabled) setMode(!active);
    else if (e.key === 'Escape' && active) setMode(false);
  });
  main.addEventListener('pointerdown', e => {
    if (active && e.target.closest('.fb-eligible .video-film')) e.stopPropagation();
  }, true);
  main.addEventListener('click', e => {
    if (!active || e.target.closest('.fb-card, .video-pick-basis summary')) return;
    const card = e.target.closest('.fb-eligible');
    if (!card) return;
    e.stopPropagation();
    e.preventDefault();
    const target = targets.get(card.dataset.feedbackId);
    const pick = e.target.closest('.video-discovery-pick[data-discovery-id],.moment-shot[data-discovery-id]');
    const sound = e.target.closest('.video-sound-pick');
    const field = pick ? 'discovery:' + pick.dataset.discoveryId : sound ? 'media' :
      e.target.closest('.is-highlight, .video-evidence') ? 'highlight' :
      e.target.closest('.is-representative') ? 'representative' :
      e.target.closest('.badge, label, .video-hold') ? 'recommendation' :
      e.target.closest('.meta p, .video-meta p') ? 'reason' : 'media';
    const frame = e.target.closest('[data-at]');
    if (pick && !(field in target.fields)) return notify('片段已改变，请刷新后再批注。');
    compose(target, card, field, frame ? Number(frame.dataset.at) : null, Number(frame?.dataset.end), !!sound);
  }, true);

  function stopPicker() {
    picker?.destroy();
    picker = null;
  }
  panel.addEventListener('cancel', e => { if (pending) e.preventDefault(); });
  panel.addEventListener('close', () => { stopPicker(); panel.replaceChildren(); });
  function view(title, list = false) {
    stopPicker();
    panel.classList.toggle('fb-list', list);
    const bar = node('div', 'fb-heading');
    const h = node('h2', '', title);
    h.id = 'fb-title';
    bar.append(h, button('关闭', () => panel.close(), 'fb-link'));
    const body = node('div', 'fb-body');
    const error = node('p', 'fb-error');
    error.setAttribute('role', 'alert');
    panel.replaceChildren(bar, error, body);
    document.querySelectorAll('#app video').forEach(video => video.pause());
    if (!panel.open) panel.showModal();
    else bar.querySelector('button').focus();
    panel.scrollTop = 0;
    return body;
  }
  function preview(body, target, anchor, readOnly) {
    const slot = node('div', 'fb-preview');
    body.prepend(slot);
    if (!target?.playable) {
      slot.textContent = target ? '暂无可用预览' : '素材或判断已改变，请在工作台重新定位。';
      return;
    }
    const src = base + (target.kind === 'photo' ? 'preview/' + target.id : 'video-asset/' + target.id + '/play.mp4');
    picker = window.mountFeedbackPicker(slot, {kind:target.kind, src, duration:target.duration, anchor, readOnly});
  }
  function compose(target, card, initial = 'media', at = null, end = null, sound = false) {
    const player = card.querySelector('video:not(.video-skim)');
    if (at == null && player) at = player.currentTime;
    const anchor = at != null && at >= 0 && at < target.duration ? {at} : {};
    if (anchor.at != null && end > anchor.at && end <= target.duration) anchor.end = end;
    const body = view('写批注');
    preview(body, target, anchor, false);
    const form = node('form', 'fb-side');
    const field = select('反馈对象', ['media', ...Object.keys(target.fields)].map(key => [key, fieldLabel(key)]));
    field.value = initial in target.fields ? initial : 'media';
    const prior = node('p', 'fb-prior');
    field.onchange = () => { prior.textContent = target.fields[field.value] || ''; };
    field.onchange();
    const peers = [...targets.values()].filter(p => p.kind === target.kind && p.id !== target.id);
    const peer = select('对比素材', [['','选择对比素材…'], ...peers.map(p=>[p.id,p.name])]);
    peer.hidden = true;
    const chips = node('div', 'fb-chips');
    let tag = 'other';
    for (const [key, title] of Object.entries(tags)) {
      if (key === 'timing' && target.kind !== 'video' || key === 'prefer' && !peers.length) continue;
      const chip = button(title, () => {
        tag = key;
        for (const option of chips.children) option.setAttribute('aria-pressed', String(chip === option));
        peer.hidden = key !== 'prefer';
        peer.required = !peer.hidden;
        note.required = key === 'other';
        if (!field.value.startsWith('discovery:') && !sound) {
          if (key === 'missed') field.value = target.kind === 'video' ? 'highlight' : 'recommendation';
          if (key === 'timing' && !['highlight','representative'].includes(field.value)) field.value = 'highlight';
        }
        field.onchange();
      });
      chip.setAttribute('aria-pressed', String(key === tag));
      chips.append(chip);
    }
    const note = node('textarea');
    note.setAttribute('aria-label','反馈内容');
    note.placeholder = sound ? '你听到了什么？想留下哪段原声？' : '说说哪里好，或者希望怎样调整…';
    note.maxLength = 1200;
    note.required = true;
    const submit = node('button', 'primary', '提交反馈');
    submit.type = 'submit';
    submit.dataset.folderWrite = '';
    const footer = node('div', 'fb-footer');
    footer.append(button('取消', () => panel.close()), submit);
    form.append(node('strong', 'fb-name', target.name), field, prior, chips, peer, note,
      node('p', 'fb-muted-text', '保存在本机。回到对话说「处理工作台反馈」即可。'), footer);
    form.onsubmit = async e => {
      e.preventDefault();
      if (pending) return;
      const compare = tag === 'prefer' ? {peer_id:peer.value, peer_token:targets.get(peer.value)?.token} : {};
      try {
        const saved = await sync({action:'create', media_id:target.id, token:target.token, field:field.value,
          tag, note:note.value.trim(), anchor:picker?.getAnchor() || {}, ...compare});
        if (saved) { panel.close(); notify('反馈已保存，可继续批注。'); }
      } catch (error) { panel.querySelector('.fb-error').textContent = error.message; }
    };
    body.append(form);
  }

  function inbox(mediaId, filter = 'all') {
    const body = view('反馈箱 · Beta', true);
    const bar = node('div', 'fb-chips');
    const status = select('反馈状态', Object.entries({all:'全部状态', ...statuses}));
    status.value = filter;
    const list = node('div', 'fb-threads');
    const help = node('p', 'fb-muted-text');
    function show() {
      const shown = items.filter(t => (!mediaId || t.media_id === mediaId) &&
        (status.value === 'all' || status.value === t.status));
      list.replaceChildren();
      help.textContent = locked ? lockedText : '请在对话中说「处理工作台反馈」。处理后在这里查看并验证建议。';
      if (!shown.length) list.append(node('p', 'fb-empty', items.length ? '没有符合条件的反馈。' :
        '还没有反馈。按 C 进入批注模式，再点击素材或 AI 判断。'));
      for (const t of shown) {
        const row = button('', () => detail(t, () => inbox(mediaId, status.value)), 'fb-thread');
        row.append(node('span', 'fb-status fb-' + t.status, statusText(t)),
          node('strong', '', t.name), node('small', '', caption(t)),
          node('span', '', tags[t.tag] + (t.note ? ' · ' + t.note : '')));
        list.append(row);
      }
    }
    status.onchange = show;
    bar.append(status);
    if (mediaId) bar.append(button('查看全部素材', () => inbox()));
    const update = async () => { if (await sync()) show(); };
    bar.append(button('刷新', update, 'fb-link fb-refresh'));
    body.append(bar, list, help);
    show();
    update();
  }

  function detail(thread, back) {
    const body = view('反馈详情');
    const target = !thread.stale && !thread.locked && targets.get(thread.media_id);
    if (thread.locked) body.append(node('div', 'fb-preview', lockedText));
    else preview(body, target, thread.anchor, true);
    if (target?.playable && thread.proposed_anchor && thread.status === 'needs_review') {
      const toggle = button('预览建议区间', () => {
        const suggested = toggle.getAttribute('aria-pressed') !== 'true';
        stopPicker();
        body.querySelector('.fb-preview').remove();
        preview(body, target, suggested ? thread.proposed_anchor : thread.anchor, true);
        toggle.setAttribute('aria-pressed', String(suggested));
        toggle.textContent = suggested ? '回到原批注' : '预览建议区间';
        body.querySelector('.fb-preview').append(toggle);
      }, 'fb-alternate');
      body.querySelector('.fb-preview').append(toggle);
    }
    const side = node('section', 'fb-side');
    side.append(node('strong', 'fb-name', thread.name), node('small', '', caption(thread)),
      node('span', 'fb-status fb-' + thread.status, statusText(thread)),
      node('p', 'fb-quote', tags[thread.tag] + (thread.note ? ' · ' + thread.note : '')));
    if (!thread.locked && thread.peer_id) side.append(node('p', '', '比较对象 · ' + (targets.get(thread.peer_id)?.name || '素材已变化')));
    const compare = (title, value, cls) => {
      const part = node('div', cls);
      part.append(node('small','',title),node('p','',value || '暂无'));
      side.append(part);
    };
    if (thread.before || thread.after) compare(thread.proposed_field && thread.field === 'media' ?
      '原判断 · ' + fieldLabel(thread.proposed_field) : '原判断', thread.before, 'fb-before');
    if (thread.after) compare('建议调整为', thread.after, 'fb-after');
    if (thread.reply) compare('处理说明', thread.reply, 'fb-reply');
    const effect = thread.effect;
    const change = action => async () => {
      const payload = {action, id:thread.id, version:thread.version};
      if (action === 'accept' && effect) {
        payload.decision_token = effect.token;
        payload.choice = side.querySelector('.fb-options input:checked')?.value;
      }
      if (!await sync(payload)) return;
      if (action === 'accept') {
        history.replaceState(null, '', '#feedback-box');
        location.reload();
      } else {
        back();
      }
    };
    const accept = button('采纳修改', change('accept'), 'primary');
    if (effect) {
      compare('按当前勾选确认整理后', effect.current, 'fb-before');
      if (effect.alternative) {
        accept.disabled = true;
        const options = node('fieldset', 'fb-options');
        options.append(node('legend', '', '采纳时如何处理这张照片？'));
        for (const [value, label] of [['sync', '同步勾选：' + effect.alternative],
          ['preserve', '只改建议，保持当前选择：' + effect.current]]) {
          const option = node('label');
          const input = node('input');
          input.type = 'radio';
          input.name = 'photo-choice';
          input.value = value;
          input.onchange = () => { accept.disabled = false; };
          option.append(input, document.createTextNode(label));
          options.append(option);
        }
        side.append(options);
      } else if (effect.protected) {
        side.append(node('p', 'fb-lock-note', '只修改建议，保留手动勾选或待复核状态。'));
      }
      side.append(node('p', 'fb-muted-text', '采纳不会立即移动文件。'));
    }
    if (thread.history?.length) {
      const log = node('details', 'fb-log');
      log.append(node('summary', '', '处理记录 · ' + thread.history.length));
      const verbs = {create:'已提交', propose:'建议修改', apply:'建议修改', block:'需补充', accept:'已采纳', reject:'已退回', reopen:'已重新打开'};
      for (const step of thread.history) {
        log.append(node('p', '', [verbs[step.action] || step.action, step.at, step.reply,
          step.before, step.after, step.outcome].filter(Boolean).join(' · ')));
      }
      side.append(log);
    }
    const nav = node('div', 'fb-chips');
    nav.append(button('返回列表', back, 'fb-link'));
    if (target) nav.append(button('定位素材', () => locate(target), 'fb-link'));
    side.append(nav);
    const actions = node('div', 'fb-footer');
    actions.dataset.folderWrite = '';
    if (target && thread.status === 'needs_review') {
      actions.append(button('退回重审', change('reject')), accept);
    } else if (target && ['resolved','blocked'].includes(thread.status)) {
      actions.append(button('重新打开', change('reopen')));
    }
    side.append(actions);
    body.append(side);
  }

  function clearHash() { history.replaceState(null, '', location.pathname + location.search); }
  function focusCard(card) {
    card.scrollIntoView({block:'center'});
    card.classList.add('fb-found');
    setTimeout(() => card.classList.remove('fb-found'), 2500);
  }
  function locate(target) {
    panel.close();
    const sameTab = (target.kind === 'video') === videoView;
    const card = sameTab && Array.from(cards()).find(c => c.dataset.feedbackId === target.id);
    if (card) focusCard(card);
    else {
      const page = deskUrl(target.kind === 'video') + '#feedback-' + target.id;
      location.assign(page);
      if (sameTab) location.reload();
    }
  }
  new MutationObserver(() => {
    if (!videoView && typeof state !== 'undefined' && state && Boolean(state.current_round) !== locked) sync();
    decorate();
  }).observe(main, {childList:true});
  window.addEventListener('focus', () => {
    if (!panel.open) sync();
    else if (panel.classList.contains('fb-list')) panel.querySelector('.fb-refresh')?.click();
  });
  if (location.hash === '#feedback-box') {
    clearHash();
    inbox();
  } else sync();
})();
