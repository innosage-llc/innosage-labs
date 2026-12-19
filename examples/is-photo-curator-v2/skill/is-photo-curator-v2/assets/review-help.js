// Shared help drawer for Photo Curator v2 (unified workbench — no Classic/Event mode switch).
addEventListener('DOMContentLoaded', () => {
  const header = document.querySelector('body > header');
  if (!header) return;
  const css = document.createElement('style');
  css.textContent = `
    #rh-open{padding:6px 12px;font-size:13px;font-weight:500;line-height:1.4;min-height:36px;
      background:#fff;color:#17251D;border:1px solid #6D917B;border-radius:10px;cursor:pointer;white-space:nowrap}
    #rh-open:hover{background:#EAF4EC;color:#185E39;border-color:#185E39}
    #rh{position:fixed;inset:0 0 0 auto;margin:0;padding:0;border:0;border-radius:0;
      width:min(455px,100vw);max-width:100vw;height:100%;max-height:100%;overflow:auto;
      background:#fff;color:#17251D;box-shadow:-10px 0 40px #15291a1f;overscroll-behavior:contain;
      text-align:left;line-height:1.6;font-size:14px}
    #rh::backdrop{background:#102b2040}
    #rh .rh-head{position:sticky;top:0;background:#fff;display:flex;gap:6px;align-items:center;
      border-bottom:1px solid #DCE8DF;padding:14px 20px;z-index:1}
    #rh h2{margin:0 auto 0 0;font-size:18px;letter-spacing:0}
    #rh h3{margin:12px 0 6px;font-size:16px}
    #rh button{cursor:pointer;max-width:100%;white-space:normal;font:inherit;font-weight:550;
      background:transparent;border:0;border-radius:8px;padding:7px 11px;color:#185E39}
    #rh button:disabled{opacity:.6;cursor:wait}
    #rh .rh-primary{background:#185E39;color:#fff;padding:9px 16px}
    #rh .rh-action{border:1px solid #6D917B;text-align:left;margin:4px 6px 4px 0}
    #rh .rh-confirm{color:#fff;background:#8e431d}
    #rh button:hover{background:#EAF4EC;color:#123b25}
    #rh .rh-primary:hover{background:#134C2E;color:#fff}
    #rh .rh-confirm:hover{background:#733414;color:#fff}
    #rh :focus-visible,#rh-open:focus-visible{outline:3px solid #D97706;outline-offset:2px}
    #rh .rh-body{padding:0 22px 36px}
    #rh .rh-now{padding:16px 22px;background:#F3F7F4;border-bottom:1px solid #DCE8DF}
    #rh .rh-now strong{display:block;font-size:16px}
    #rh p{margin:5px 0 12px;color:#4B5E53;font-size:14px}
    #rh .rh-row{border-bottom:1px solid #DCE8DF}
    #rh .rh-row>button{display:flex;justify-content:space-between;align-items:center;text-align:left;
      width:100%;gap:10px;border-radius:0;color:#17251D;font-size:15px;padding:13px 0}
    #rh .rh-row>button::after{content:'+';color:#4B5E53;font-size:18px;font-weight:400}
    #rh .rh-row>button[aria-expanded=true]::after{content:'−'}
    #rh .rh-row>div{padding:0 0 14px 14px;border-left:2px solid #6D917B;margin-bottom:10px}
    #rh .rh-note{color:#7C4310;margin:0;padding:10px 22px;background:#FFF7EB}
    #rh .rh-note:empty{display:none}
    #rh .rh-small{font-size:12px;color:#5F7367;margin-top:16px}
    #rh textarea{width:100%;height:120px;font:inherit}
  `;
  document.head.append(css);
  const el = (tag, text = '', cls = '') => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    n.textContent = text;
    return n;
  };
  const button = (text, click, cls = '') => {
    const b = el('button', text, cls);
    b.type = 'button';
    b.onclick = click;
    return b;
  };

  let en = false, current, timer, preview, busy = false, topic = '', generation = 0;
  try { en = sessionStorage.getItem('pc-help-lang') === 'en'; } catch {}
  const t = (zh, english) => en ? english : zh;
  const dialog = el('dialog'), top = el('div', '', 'rh-head'), now = el('div', '', 'rh-now');
  const note = el('p', '', 'rh-note'), body = el('div', '', 'rh-body');
  dialog.id = 'rh';
  dialog.setAttribute('aria-labelledby', 'rh-title');
  note.setAttribute('role', 'status');
  dialog.append(top, now, note, body);

  const open = button(t('帮助', 'Help'), () => {
    dialog.showModal();
    current = null; topic = ''; preview = null; note.textContent = '';
    render();
    refresh();
    timer = setInterval(refresh, 3000);
  });
  open.id = 'rh-open';
  open.setAttribute('aria-haspopup', 'dialog');
  const utils = header.querySelector('.wb-utils');
  if (utils) utils.append(open);
  else header.append(open);
  document.body.append(dialog);
  dialog.onclose = () => { clearInterval(timer); generation++; open.focus(); };
  dialog.addEventListener('keydown', e => e.stopPropagation());

  const labels = {
    preparing: ['准备素材', 'Preparing media'], review: ['AI 复核中', 'AI review'],
    checking: ['核验结果', 'Checking results'], paused: ['分析已暂停', 'Analysis paused'],
    pausing: ['已请求暂停', 'Pause requested'], ready: ['分析已完成', 'Analysis complete'],
    idle: ['自由选片', 'Browsing'], v1_guard: ['检测到旧版整理记录', 'Legacy v1 round active'],
    blocked: ['分析受阻', 'Analysis blocked'], recovery: ['请检查工作台状态', 'Check workspace'],
    interrupted: ['重置中断', 'Reset interrupted'],
  };
  const steps = {
    scan: ['读取素材', 'Reading'], poster: ['生成封面', 'Posters'], preview: ['播放预览', 'Previews'],
    sound: ['原声线索', 'Audio'], photos: ['照片', 'Photos'], videos: ['视频', 'Videos'], events: ['事件分组', 'Events'],
  };
  const actions = {
    recommendations: ['恢复 AI 推荐', 'Use AI photo picks'],
    reassess: ['重新进行 AI 分析', 'Reassess with AI'],
    fresh: ['恢复初始工作状态', 'Start a clean round'],
    undo: ['恢复上次快照', 'Restore previous snapshot'],
    recover: ['恢复重置前的记录', 'Recover interrupted reset'],
  };

  const copy = (label, message) => button(label, async e => {
    const b = e.currentTarget;
    try {
      await navigator.clipboard.writeText('$is-photo-curator-v2 ' + message);
      b.textContent = t('已复制，请粘贴到对话', 'Copied. Paste in chat');
      window.pcDiagnostics?.record('copied');
    } catch {
      const field = el('textarea');
      field.readOnly = true;
      field.value = '$is-photo-curator-v2 ' + message;
      b.replaceWith(field); field.focus(); field.select();
    }
  }, 'rh-action');

  function promptFor() {
    const cmd = current?.scope === 'photos' ? '2' : '1';
    const audio = current?.audio === false ? t('仅看画面，保持关闭原声分析。', ' Preserve visual-only mode.') : '';
    const review = current?.independent_review ? t(
      '本轮已确认重评。可复用预览与抽帧，待办批次须重新查看证据、独立判断，不可沿用上轮判断文件。',
      ' Reassessment confirmed. Reuse previews and frames. Reinspect pending batches independently.'
    ) : '';
    return cmd + t(
      '，请核对当前文件夹的整理状态和工作台，按已授权范围开始或继续。保留选择与有效缓存，逐批处理到核验通过。不要重置、移动原件或启动重复任务。',
      ' Check this folder and desk. Start or resume within the authorized scope. Keep choices and valid caches through final verification. Do not reset or move originals.'
    ) + audio + review;
  }

  async function api(payload) {
    const res = await fetch(location.pathname + 'review-help', payload ? {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    } : { cache: 'no-store' });
    const data = await res.json();
    if (!res.ok) throw Error(data.error || 'changed');
    return data;
  }

  async function refresh() {
    if (busy || preview) return;
    const id = ++generation;
    try {
      const next = await api();
      if (id !== generation || !dialog.open) return;
      const changed = !current || ['run', 'phase', 'can_reset', 'can_undo'].some(k => current[k] !== next[k]);
      current = next;
      if (changed) render(); else statusLine();
    } catch {
      if (id !== generation) return;
      current = null;
      render();
    }
  }

  async function act(payload) {
    if (busy) return;
    generation++;
    busy = true; note.textContent = '';
    const submit = dialog.querySelector(':focus');
    if (submit) submit.disabled = true;
    try {
      const result = await api(payload);
      if (payload.op === 'preview') preview = { ...result, action: payload.action };
      else {
        preview = null; current = result; topic = 'resume';
        if (payload.op === 'confirm') {
          const query = result.phase === 'paused' ? '?curating=' + encodeURIComponent(result.run) : '?tab=curate';
          history.replaceState(null, '', location.pathname + query + '#review-help');
          location.reload();
          return;
        }
      }
      render();
      body.querySelector('button')?.focus();
    } catch (err) {
      preview = null; current = null;
      note.textContent = err.message === 'unfinished'
        ? t('请先完成照片分析。', 'Finish photo analysis first.')
        : t('操作未确认。请检查文件、进度和其他窗口后重试。', 'Action unconfirmed. Check files and progress, then retry.');
      render();
    } finally { busy = false; }
  }

  function statusLine() {
    const s = current;
    if (!s) {
      now.replaceChildren(
        el('strong', t('正在核对工作台', 'Checking the workbench')),
        el('p', t('若连接中断，请回对话查看任务，勿重复启动。', 'If disconnected, check your chat before starting again.'))
      );
      return;
    }
    const count = steps[s.step] && s.total ? t(...steps[s.step]) + ' ' + s.done + ' / ' + s.total : '';
    const age = s.age != null && s.phase === 'review' ? t('距上次报告 ' + s.age + ' 秒', 'Last report ' + s.age + 's ago') : '';
    const safety = t('选片全程不移动原件 · 随时可导出精选集或清理淘汰项', 'Originals stay in place · Export or clean up anytime');
    const title = [t('统一选片台 v2', 'Unified Workbench v2'), t(...(labels[s.phase] || labels.idle))].join(' · ');
    const hint = [count, age, safety].filter(Boolean).join(' · ');
    if (!now.firstChild) now.append(el('strong'), el('p'));
    now.firstChild.textContent = title;
    now.children[1].textContent = hint;
  }

  function render() {
    const title = el('h2', t('选片帮助', 'Workbench Help'));
    title.id = 'rh-title';
    top.replaceChildren(
      title,
      button(t('English', '中文'), () => {
        en = !en;
        try { sessionStorage.setItem('pc-help-lang', en ? 'en' : 'zh'); } catch {}
        open.textContent = t('帮助', 'Help');
        render();
      }),
      button(t('关闭', 'Close'), () => dialog.close())
    );
    now.replaceChildren();
    body.replaceChildren();
    statusLine();
    if (!current) {
      body.append(
        button(t('重新连接', 'Reconnect'), refresh, 'rh-action'),
        copy(t('复制诊断指令', 'Copy diagnostic prompt'), t('导出选片诊断', 'export diagnostics'))
      );
      return;
    }
    const s = current;
    const ask = action => button(t(...actions[action]), () => act({ op: 'preview', action }), 'rh-action');
    if (preview) {
      const { action, photos, videos, choices, protected: held, token } = preview;
      const impact = {
        recommendations: ['用已有 AI 推荐替换照片保留/淘汰选择，不会重新分析。', 'Replace photo selections with existing AI recommendations without re-running analysis.'],
        reassess: ['重做照片、视频建议和事件分组。保留手动选择和受保护的剪辑。', 'Renew AI advice and event groups while keeping manual choices and protected edits.'],
        fresh: ['清空本轮勾选、待复核、剪辑选择和反馈。旧记录存入快照。', 'Clear current picks, holds, clip edits and feedback. Saves a backup snapshot.'],
        undo: ['用上次快照替换当前工作记录。', 'Restore previous review snapshot.'],
        recover: ['恢复中断前的工作记录。', 'Recover records from before interruption.'],
      };
      body.append(el('h3', t(...actions[action])), el('p', t(...impact[action])));
      if (photos != null) {
        body.append(el('p', t(
          `${photos} 张照片 · ${choices} 张手动选择或待复核 · ${videos} 条视频 · ${held} 条受保护`,
          `${photos} photos · ${choices} manual choices/holds · ${videos} videos · ${held} protected`
        )));
      }
      body.append(
        el('p', t('原件、精选集导出与有效预览不受影响。', 'Originals, exports and valid previews stay untouched.')),
        button(t('取消', 'Cancel'), () => { preview = null; render(); refresh(); }, 'rh-action'),
        button(t('确认', 'Confirm'), () => act({ op: 'confirm', action, token }), 'rh-confirm')
      );
      return;
    }
    if (s.phase === 'interrupted') { body.append(ask('recover')); return; }
    const paragraph = (zh, english) => el('p', t(zh, english));
    const active = s.can_pause || s.phase === 'pausing';
    if (s.can_pause) now.append(button(t('暂停分析', 'Pause analysis'), () => act({ op: 'pause', run: s.run }), 'rh-primary'));
    if (s.phase === 'paused') now.append(copy(t('复制继续指令', 'Copy resume prompt'), promptFor()));
    if (s.v1_guard) now.append(paragraph(s.v1_guard, s.v1_guard));

    function row(id, zh, english, ...children) {
      const group = el('div', '', 'rh-row'), panel = el('div');
      panel.id = 'rh-' + id;
      panel.append(...children);
      const b = button(t(zh, english), () => {
        topic = topic === id ? '' : id;
        for (const item of body.querySelectorAll('.rh-row')) {
          const show = item.lastChild.id === 'rh-' + topic;
          item.firstChild.setAttribute('aria-expanded', String(show));
          item.lastChild.hidden = !show;
        }
        b.scrollIntoView({ block: 'nearest' });
      });
      b.setAttribute('aria-controls', panel.id);
      b.setAttribute('aria-expanded', String(topic === id));
      panel.hidden = topic !== id;
      group.append(b, panel);
      body.append(group);
    }

    row('model-guide', 'v2 选片台怎么用？', 'How does v2 work?',
      paragraph('所有操作都在同一个选片台完成：左侧切换组织视角（按事件 / 相似与重复 / 按时间），右侧按素材类型筛选（全部 / 照片 / 视频 / 其他），二者可自由组合。',
        'Everything lives in one workbench: switch organization lens (Events / Similar & Duplicates / Timeline) and media type (All / Photos / Videos / Other) independently.'),
      paragraph('保留的原件始终留在原位。你随时可以切换到「精选素材库」导出精选集或一键成片，也可以点击底部「清理淘汰素材」将待淘汰项移入系统废纸篓或根目录「待清理」文件夹。',
        'Keepers always stay in place. Curated Library is live anytime for exporting or creating movies, and Clean Up moves only discards to OS Trash or a deletable outbox folder.'));
    row('pause', '怎样暂停或继续 AI 分析？', 'How do I pause or resume?',
      paragraph('分析中点击上方「暂停分析」，待状态变为「分析已暂停」后即可切换模型或稍后继续。',
        'Click Pause analysis and wait for confirmation before switching models or resuming later.'),
      ...(!active ? [copy(t('复制继续指令', 'Copy resume prompt'), promptFor())] : []));
    row('reset', '重新开始或撤销重置', 'Start over or undo',
      paragraph('恢复 AI 推荐仅重置照片勾选；重新分析会保留你的手动选择；从头开始会先保存快照再清空本轮选择。',
        'Use AI picks resets photo selections; reassess preserves manual picks; start clean saves a snapshot first.'),
      ...(s.can_reset ? [
        ...(s.recommended ? [ask('recommendations')] : []),
        ask('reassess'),
        ask('fresh'),
        ...(s.can_undo ? [ask('undo')] : []),
      ] : []));
    row('diag', '导出本地诊断包', 'Export local diagnostics',
      paragraph('仅包含步骤、耗时与错误代码，绝不包含照片、文件名或对话内容。',
        'Contains step timings and error codes only — never photos, file names, or chats.'),
      button(t('下载诊断包 (.zip)', 'Download diagnostics (.zip)'), () => window.pcDiagnostics?.download(), 'rh-action'));

    if (s.revision) {
      body.append(el('p', t('版本修订：' + s.revision, 'Revision: ' + s.revision), 'rh-small'));
    }
  }

  if (location.hash === '#review-help') {
    open.click();
    history.replaceState(null, '', location.pathname + location.search);
  }
});
