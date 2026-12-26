// The strip belongs to the folder's workbench shell, outside both replaceable tab views.
window.createAudioPass = function(options) {
  'use strict';
  const {start, settings, reconnect, browse} = options;
  const strip = document.getElementById('wb-pass');
  const agent = strip.querySelector('.wb-pass-agent');
  const title = strip.querySelector('.wb-pass-copy strong');
  const description = title.nextElementSibling;
  const progress = strip.querySelector('.wb-pass-progress');
  const meter = progress.querySelector('progress');
  const count = progress.querySelector('strong');
  const action = strip.querySelector('.wb-pass-action');
  const findings = strip.querySelector('.wb-pass-findings');
  findings.onclick = () => settings(true);
  const motion = strip.querySelector('.wb-pass-motion');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let manualPause = false;
  window.drawDeskAgent(agent);
  function syncMotion() {
    agent.classList.toggle('still', reduced.matches || manualPause);
    motion.disabled = reduced.matches;
    motion.textContent = reduced.matches ? '已减少动态效果' : manualPause ? '开启动效' : '暂停动效';
  }
  motion.onclick = () => { manualPause = !manualPause; syncMotion(); };
  reduced.addEventListener('change', syncMotion);
  syncMotion();

  // Leave native disabled flags (empty selection, failed preview, busy editor, etc.)
  // under their existing owners. Inert also covers keyboard and pointer-only handles.
  const writes = [
    '[data-folder-write]', '.wb-check-btn', '.wb-mini-btn', '.video-decisions input',
    '.video-hold', '.video-context-one:not(.video-settings)', '.video-context-start',
    '.video-trim-handle', '.video-trim-note button', '.video-remember', '.video-undo-edit',
    '.video-row-remove', '.video-add-pick', '.video-line-take', '.video-wave-fields input',
    '.video-srt', '.lib-style', '.lib-ask', '.lib-brief-input', '.lib-switch button',
    '.lib-view .lib-create', '.fb-mode', '.fb-write', '.rh-write', '.rh-confirm',
    '.wb-regroup input', '.wb-regroup select'
  ].join(',');
  function freeze(node) {
    if (node.inert) return;
    node.inert = true;
    node.dataset.audioFrozen = '';
    node.setAttribute('aria-disabled', 'true');
  }
  const additions = new MutationObserver(records => {
    for (const record of records) for (const child of record.addedNodes) {
      if (child.nodeType !== 1 || !child.isConnected) continue;
      if (child.matches(writes)) freeze(child);
      child.querySelectorAll(writes).forEach(freeze);
    }
  });
  function lock(value) {
    if (value === document.body.hasAttribute('data-audio-locked')) return;
    document.body.toggleAttribute('data-audio-locked', value);
    if (value) {
      document.querySelectorAll(writes).forEach(freeze);
      additions.observe(document.body, {subtree:true, childList:true});
    } else {
      additions.disconnect();
      for (const node of document.querySelectorAll('[data-audio-frozen]')) {
        node.inert = false;
        delete node.dataset.audioFrozen;
        node.removeAttribute('aria-disabled');
      }
    }
    document.dispatchEvent(new Event('folder-access'));
  }

  function show(state, label, detail, caption, click) {
    strip.hidden = false;
    strip.dataset.state = state;
    const listening = state === 'running';
    agent.hidden = motion.hidden = !listening;
    progress.hidden = !listening;
    if (title.textContent !== label) title.textContent = label;
    if (description.textContent !== detail) description.textContent = detail;
    action.hidden = !caption;
    action.textContent = caption || '';
    action.classList.toggle('wb-btn-primary', state === 'ready');
    action.onclick = click;
  }

  return function draw(audio, job, uncertain, refreshing, starting) {
    lock(!!(job?.active || uncertain));
    action.disabled = starting;
    findings.hidden = true;
    if (uncertain) {
      return show('reconnecting', '正在确认分析进度', '本机连接中断，暂时只读。重新连接会查询原任务。', '重新连接', reconnect);
    }
    if (job?.active) {
      const preview = job.phase === 'preview';
      count.textContent = job.total ? (preview ? '已准备预览 ' : '已分析 ') + job.done + ' / ' + job.total + ' 项'
        : preview ? '正在准备预览' : '正在检查音轨';
      meter.hidden = !job.total;
      if (job.total) { meter.max = job.total; meter.value = job.done; }
      return show('running', '正在分析声音', '本文件夹暂时只读，可浏览和播放。分析结束后自动恢复编辑。', '查看素材', browse);
    }
    if (refreshing) {
      return show('refreshing', '声音分析已结束', '已恢复编辑，正在更新结果。', '刷新结果', reconnect);
    }
    if (!audio?.enabled) { strip.hidden = true; return; }
    const sum = key => audio.videos[key] + audio.live[key];
    const pending = sum('pending');
    if (!job) {
      if (!pending) { strip.hidden = true; return; }
      return show('ready', '为这组素材补充声音线索',
        '在本机分析 ' + pending + ' 项视频和实况照片。原有选片保留，分析期间可浏览，暂时不能编辑。', '开始声音分析', start);
    }
    if (job.error || (job.failed && job.failed === job.total)) {
      findings.hidden = !sum('cues');
      return show('failed', '声音分析未完成', '已恢复编辑，原有选片未变。' + (job.error || '请检查声音能力后重试。'),
        pending ? '重新分析' : '查看声音能力', pending ? start : settings);
    }
    if (job.failed) {
      findings.hidden = !sum('cues');
      const saved = sum('cues') ? '已保存 ' + sum('assets') + ' 项素材的 ' + sum('cues') + ' 条声音线索。' : '原有选片未变。';
      return show('partial', '还有 ' + job.failed + ' 项未能分析', '已恢复编辑。' + saved,
        pending ? '重试这 ' + pending + ' 项' : '查看声音能力', pending ? start : settings);
    }
    if (sum('cues')) {
      return show('complete', '声音分析完成', '已恢复编辑。' + sum('assets') + ' 项素材中找到 ' + sum('cues') +
        ' 条声音线索，原有选片未变。', '查看声音线索', () => settings(true));
    }
    show('complete', '未找到声音线索，已恢复编辑', '原有选片未变。');
  };
};
