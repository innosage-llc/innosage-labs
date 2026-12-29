// Shared help drawer for Photo Curator v2 (unified workbench — no Classic/Event mode switch).
addEventListener('DOMContentLoaded', () => {
  const header = document.querySelector('body > header');
  if (!header) return;
  const css = document.createElement('style');
  css.textContent = `
    #rh-open{padding:6px 12px;font-size:13px;font-weight:500;line-height:1.4;min-height:36px;
      background:#fff;color:#17251D;border:1px solid #DCE8DF;border-radius:10px;cursor:pointer;white-space:nowrap}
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
    #rh .rh-stages{margin:6px 0 12px;padding-left:18px;color:#2c4336;font-size:13px}
    #rh .rh-stages li{margin:6px 0;line-height:1.5}
    #rh .rh-stages strong{color:#17251D}
    #rh .rh-verify{background:#F3F7F4;border:1px solid #DCE8DF;border-radius:10px;padding:10px 12px;margin:8px 0 4px;font-size:13px;color:#244135}
    #rh .rh-verify-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;font-weight:600;color:#17251D}
    #rh .rh-verify-badge{display:inline-block;padding:2px 8px;border-radius:999px;font-size:12px;background:#e4efe8;color:#1b5c39}
    #rh .rh-verify ul{margin:4px 0 0;padding-left:16px;color:#395244}
    #rh .rh-verify li{margin:3px 0;line-height:1.45}
    #rh .rh-folder{overflow-wrap:anywhere;direction:ltr;unicode-bidi:isolate}
    #rh .rh-start{margin:16px 0 4px}
    #rh .rh-start button{color:#8e431d;border-color:#bd8b70}
    #rh .rh-start button:disabled{opacity:.6;cursor:default}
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

  let handoff;
  let en = false, current, timer, preview, busy = false, topic = '', generation = 0;
  try { en = sessionStorage.getItem('pc-help-lang') === 'en'; } catch {}
  const t = (zh, english) => en ? english : zh;

  // Both surfaces use the same run receipt. Never
  // derive missing values from the current folder or the user's sign-in.
  const format = n => n.toLocaleString(en ? 'en-US' : 'zh-CN', { maximumFractionDigits: 4 });
  const positive = n => Number.isFinite(n) && n > 0;
  const unitLabel = unit => unit === 'photos' ? t('每 100 张符合条件的照片', 'per 100 eligible photos')
    : unit === 'video' ? t('每分钟原视频', 'per minute of source video')
    : unit === 'total' ? t('本轮合计', 'for this run') : '';
  function index(row) {
    if (!positive(row?.value) || !unitLabel(row.unit)) return '';
    const value = format(row.value);
    return t(`${unitLabel(row.unit)} ${value} 加权单位`, `${value} weighted units ${unitLabel(row.unit)}`);
  }
  function estimateLabel(u) {
    if (u.estimate?.legacy) return t('留存记录估算', 'Saved evidence estimate');
    if (u.status === 'partial') return t('未计量部分估算', 'Unmetered work estimate');
    return u.estimate?.partial ? t('部分估算', 'Partial estimate') : t('估算', 'Estimated');
  }
  // An unfinished review or pending host record is not a final usage gap.
  function usageFor(summary) {
    const u = summary?.usage || { status: 'unavailable' };
    if (u.status === 'unavailable' && (u.collecting || !summary?.verification?.passed)) return null;
    return u;
  }
  const known = n => Number.isFinite(n) && n >= 0;
  const fmt = (n, estimate = false) => !known(n) ? t('未知', 'Unknown')
    : n.toLocaleString(en ? 'en-US' : 'zh-CN', estimate
      ? { maximumSignificantDigits: 2 } : { maximumFractionDigits: 1 });
  const clock = ms => Math.floor(ms / 60000) + ':' + String(Math.floor(ms / 1000) % 60).padStart(2, '0');

  function renderEfficiency(node, summary) {
    const u = usageFor(summary);
    node.lang = en ? 'en' : 'zh-CN';
    if (!u) { node.replaceChildren(); return; }
    const simulated = u.simulated || u.status === 'simulated';
    const caption = simulated ? t('模拟数据', 'Simulation') : t('Token 效率', 'Token efficiency');
    const lines = [];
    const e = u.efficiency;
    function units(key, label, raw) {
      const cells = [];
      for (const media of ['photo', 'video']) {
        const row = e?.[media]?.[key];
        if (!row) continue;
        const unit = media === 'photo' ? t('张照片', 'photo') : t('分钟原视频', 'source min');
        const value = fmt(row.raw_per_unit, key === 'estimated');
        let text = t(`每${unit} ${value} Token`, `${value} tokens/${unit}`);
        if (known(row.uncached_per_unit)) {
          const covered = row.cache_coverage === row.count ? '' : ` · ${row.cache_coverage}/${row.count}`;
          text += t(`（未缓存输入 ${fmt(row.uncached_per_unit)}${covered}）`,
            ` (${fmt(row.uncached_per_unit)} uncached input${covered})`);
        }
        cells.push(text);
      }
      if (!cells.length && known(raw)) cells.push(fmt(raw) + t(' Token 合计', ' tokens total'));
      lines.push([label, cells.join(' · ')].filter(Boolean).join(' '));
    }
    if (u.status === 'no_calls') lines.push(t('未调用 AI', 'No AI calls'));
    if (u.status === 'measured' || u.status === 'simulated' || u.status === 'partial') {
      units('measured', u.status === 'partial' ? t('部分实测', 'Measured part')
        : simulated ? '' : t('实测', 'Measured'), u.raw);
    }
    if (u.estimate) units('estimated', estimateLabel(u), u.estimate.raw);
    if (u.status === 'unavailable') {
      node.textContent = (simulated ? caption + ' · ' : '') + t(
        'Token 用量无法核实或估算。普通助手分析需匹配本轮 Codex 记录才能实测。',
        'No verified token count or estimate. Agent reviews need matching Codex records for exact counts.'
      );
      return;
    }
    if (e) {
      const m = e.measured;
      const share = known(m.cache_percent) ? fmt(m.cache_percent) + '%' : fmt(null);
      const coverage = e.observed ? ` (${m.cache_coverage}/${e.observed})` : '';
      lines.push(t('输入缓存 ', 'Input cached ') + share + coverage);
      if (positive(e.videos)) lines.push(known(e.seconds_per_minute) ? t(
        `复核耗时 ${fmt(e.seconds_per_minute)} 秒/原视频分钟`,
        `Review ${fmt(e.seconds_per_minute)} s/source min`) : t('每分钟复核用时未知', 'Review time per min unknown'));
      if (known(e.retry_count)) {
        const observed = e.retry_coverage < e.submissions ? ` (${e.retry_coverage}/${e.submissions})` : '';
        lines.push(t(`重复提交 ${e.retry_count} 次`, `Resubmissions ${e.retry_count}`) + observed);
      }
    }
    node.replaceChildren();
    for (const line of [caption, ...lines].filter(Boolean)) node.append(el('span', (node.childElementCount ? ' · ' : '') + line));
  }

  function renderBreakdown(section, notes, u) {
    const e = u.efficiency;
    if (!e) return;
    const m = e.measured;
    const fields = [
      ['photos', t('照片', 'Photos')], ['live_review', t('实况声音', 'Live Photo audio')],
      ['finish', t('分组核对', 'Group checks')], ['video', t('视频综合', 'Video review')],
      ['visual', t('视频画面', 'Video frames')], ['selection', t('片段精选', 'Clip selection')],
      ['overview', t('速览', 'Overview')], ['events', t('事件整理（共用）', 'Events (shared)')],
      ['shared', t('未归属', 'Unattributed')],
    ];
    const source = t('本轮素材', 'Eligible media');
    const scope = [];
    if (positive(e.photos)) scope.push(t(`${format(e.photos)} 张照片`, `${format(e.photos)} photos`));
    if (positive(e.videos)) scope.push(t(`${format(e.videos)} 条视频，原片 ${fmt(e.source_seconds)} 秒`,
      `${format(e.videos)} videos, ${fmt(e.source_seconds)} source seconds`));
    if (scope.length) section.append(el('div', source + ' · ' + scope.join(' · ')));
    if (e.observed) section.append(el('div', t(
      `共 ${e.observed} 条记录 · 实测 ${m.count} · 本地估算 ${e.estimated.count} · 可归属阶段 ${e.attributed}`,
      `${e.observed} records · ${m.count} measured · ${e.estimated.count} locally estimated · ${e.attributed} assigned to stages`)));
    const share = known(m.cache_percent) ? fmt(m.cache_percent) + '%' : fmt(null);
    section.append(el('div', t(
      `输入缓存占比 ${share} · 配对记录 ${m.cache_coverage}/${fmt(e.observed || null)} · 缓存 ${fmt(m.cached)} / 输入 ${fmt(m.matched_input)} · 未缓存输入 ${fmt(m.uncached)}`,
      `Input cached ${share} · Matched records ${m.cache_coverage}/${fmt(e.observed || null)} · Cached ${fmt(m.cached)} / input ${fmt(m.matched_input)} · Uncached input ${fmt(m.uncached)}`)));
    if (m.count) section.append(el('div', t(
      `实测覆盖（共 ${m.count} 条） · 输入 ${m.input_coverage} · 输出 ${m.output_coverage} · 推理 ${m.reasoning_coverage} · 输入和输出齐全 ${m.raw_coverage}`,
      `Coverage in ${m.count} measured records · Input ${m.input_coverage} · Output ${m.output_coverage} · Reasoning ${m.reasoning_coverage} · Both input and output ${m.raw_coverage}`)));
    if (positive(e.videos)) {
      const frames = fmt(e.sampled_frames);
      const rates = [];
      if (e.video.measured) rates.push(t('实测 ', 'Measured ') + fmt(e.video.measured.per_frame));
      if (e.video.estimated) rates.push(t('估算 ', 'Estimated ') + fmt(e.video.estimated.per_frame, true));
      section.append(el('div', t(
        `视频复核 ${fmt(e.review_seconds)} 秒 · 采样 ${frames} 帧（${fmt(e.sampled_videos)}/${e.videos} 条） · 每帧 Token `,
        `Video review ${fmt(e.review_seconds)} s · Sampled frames ${frames} (${fmt(e.sampled_videos)}/${e.videos} videos) · Tokens/frame `
      ) + (rates.join(' · ') || fmt(null))));
    }
    const headings = [t('记录', 'Records'), t('输入', 'Input'), t('缓存', 'Cached'), t('输出', 'Output'),
      t('推理', 'Reasoning'), t('总计', 'Total')];
    function table(title, rows, time = false) {
      if (!rows.length) return;
      const grid = el('div', '', 'pc-metrics');
      grid.append(el('strong', title));
      for (const [label, values] of rows) {
        for (const key of ['measured', 'estimated']) {
          const r = values[key];
          if (!r) continue;
          const est = key === 'estimated';
          const kind = est ? t('估算', 'Estimate') : t('实测', 'Measured');
          const line = el('div', '', 'pc-metric');
          const name = el('span', label);
          if (time && !est && known(values.context)) name.append(el('small', t('上下文 ', 'Context ') + fmt(values.context)));
          line.append(name, el('span', kind));
          const cells = [r.count, r.input, r.cached, r.output, r.reasoning, r.raw];
          cells.forEach((value, i) => {
            const cell = el('span');
            const coverage = [null, r.input_coverage, r.cache_coverage, r.output_coverage, r.reasoning_coverage, r.raw_coverage][i];
            const suffix = !est && positive(coverage) && coverage < r.count ? ` ${coverage}/${r.count}` : '';
            cell.append(el('small', headings[i] + suffix, suffix ? 'pc-subset' : ''), el('b', fmt(value, est && i !== 0)));
            line.append(cell);
          });
          grid.append(line);
        }
      }
      section.append(grid);
    }
    const stages = fields.filter(([key]) => e.stages[key]).map(([key, label]) => [label, e.stages[key]]);
    if (e.retries.measured || e.retries.estimated) stages.push([t('其中重复提交', 'Of which repeated'), e.retries]);
    table(t('各阶段 Token', 'Tokens by stage'), stages);
    if (e.observed) section.append(el('div', t(
      `重复提交 ${fmt(e.retry_count)} · 可识别 ${e.retry_coverage}/${e.submissions} 次提交。重复输入已计入各阶段。`,
      `Resubmissions ${fmt(e.retry_count)} · Known for ${e.retry_coverage}/${e.submissions} submissions. Repeated input is already included in each stage.`)));
    if (e.retry_input_coverage < e.retry_count) section.append(el('div', t(
      `可单独归属输入的重复提交 ${e.retry_input_coverage}/${e.retry_count} 次。共用回复中的重复输入未知。`,
      `Input attributable to ${e.retry_input_coverage}/${e.retry_count} resubmissions. Repeated input within a shared response is unknown.`)));
    if (e.timeline.length > 1 || known(e.first_input)) {
      const occupancy = known(e.first_context) ? fmt(e.first_context) + ' → ' + fmt(e.last_context) : fmt(null);
      const input = known(e.first_input) ? fmt(e.first_input) + ' → ' + fmt(e.last_input) : fmt(null);
      section.append(el('div', t(`首末实测输入 ${input} · 上下文占用变化 ${occupancy}`,
        `First and last measured input ${input} · Context occupancy ${occupancy}`)));
      table(t('本轮用量 · 距开始时间', 'Usage over time · elapsed since start'),
        e.timeline.map(r => [clock(r.start_ms) + '–' + clock(r.end_ms), r]), true);
    }
    notes.append(el('div', t(
      '输入含缓存，输出含推理。按对应阶段合计除以本轮符合条件的照片数、原视频分钟数或采样帧数。事件与未归属工作单列。缓存占比只用输入和缓存齐全的记录，按总量相除。相同证据再次提交计为重复，不能据此判断缓存。按提交或请求时间分段，视频复核用时取自计时报告。上下文占用以主机报告为准。',
      'Input includes cache and output includes reasoning. Rates divide stage totals by eligible photos, source minutes or sampled frames. Events and unattributed work stay separate. Cache share uses sums from matched records. Repeated submissions do not prove cache hits. Time groups use submission or request time. Review duration uses the timing report. Only host readings show context occupancy.'
    ), 'pc-usage-note'));
  }

  function renderUsage(section, summary, methodology) {
    const notes = methodology || section;
    methodology?.replaceChildren();
    const u = usageFor(summary);
    if (!u) { section.replaceChildren(); return; }
    const simulated = u.simulated === true || u.status === 'simulated';
    const measured = u.status === 'measured' || u.status === 'simulated';
    const partial = u.status === 'partial';
    const noCalls = u.status === 'no_calls';
    const estimated = index(u.estimate);
    const state = noCalls ? t('未调用 AI', 'No AI calls')
      : partial ? t('仅有部分记录', 'Partial records')
      : measured ? t('实测', 'Measured') : estimated ? t('估算', 'Estimated') : t('用量不可用', 'Usage unavailable');
    const simulation = t('模拟数据', 'Simulation');
    const status = simulated ? (measured ? simulation : simulation + ' · ' + state) : state;
    const method = {
      chatgpt: 'ChatGPT', api_key: t('API 密钥', 'API key'), mixed: t('多种调用方式', 'Mixed methods'),
      ambiguous: t('调用方式无法确认', 'Method unclear'), unknown: t('调用方式未知', 'Unknown method'),
    };
    const source = [];
    if (!noCalls) {
      if (positive(u.host_calls)) source.push('Codex');
      const omitUnknown = u.method === 'unknown' && (u.host_calls || estimated || u.status === 'unavailable');
      if (Object.hasOwn(method, u.method) && !omitUnknown) {
        source.push(method[u.method]);
      }
      if (typeof u.model === 'string' && /^[\w.-]{1,100}$/.test(u.model)) source.push(u.model);
      // Unavailable records can carry a placeholder zero. Only no_calls confirms it.
      if (known(u.calls) && u.calls > 0) source.push(t(`调用 ${format(u.calls)} 次`, `${format(u.calls)} AI ${u.calls === 1 ? 'call' : 'calls'}`));
    }

    section.lang = en ? 'en' : 'zh-CN';
    const head = el('div', '', 'pc-usage-head');
    head.append(el('strong', t('本轮 Token 用量', 'Token usage this run') + ' · ' + status));
    if (source.length) head.append(el('span', source.join(' · ')));
    section.replaceChildren(head);
    if (noCalls) return;
    if (positive(u.host_calls)) notes.append(el('div', t(
      'Codex 仅统计提交判断的回复，含该回复的上下文。其他对话与准备步骤不计入，登录方式未经确认。',
      'Codex counts decision responses with their input context. Preparation and other chat turns are excluded. Sign-in is unconfirmed.'
    ), 'pc-usage-note'));
    if ((measured || partial || estimated) && u.efficiency) renderBreakdown(section, notes, u);
    if (!u.efficiency && positive(u.videos) && positive(u.photos)) section.append(el('div', t(
      `混合素材 · 本轮符合条件的照片 ${format(u.photos)} 张，视频 ${format(u.videos)} 条`,
      `Mixed review · ${format(u.photos)} eligible photos and ${format(u.videos)} videos`
    )));
    if (positive(u.covered) && u.calls > u.covered) section.append(el('div', t(
      `有 Token 记录的调用 · ${format(u.covered)}/${format(u.calls)}`,
      `Calls with token counts · ${format(u.covered)}/${format(u.calls)}`
    )));
    if (!u.efficiency && positive(u.estimated_submissions)) section.append(el('div', t(
      `本地估算覆盖 ${format(u.estimated_submissions)} 次提交 · 仅计可见材料`,
      `Local estimate covers ${format(u.estimated_submissions)} submission${u.estimated_submissions === 1 ? '' : 's'} · visible material only`
    )));
    if (!u.efficiency && (estimated || partial)) {
      if (positive(u.photos) && !u.videos) section.append(el('div', t(
        `本轮符合条件的照片 ${format(u.photos)} 张`, `${format(u.photos)} eligible photos this run`
      )));
      if (positive(u.seconds) && !u.photos) section.append(el('div', t(
        `本轮原视频共 ${format(u.seconds)} 秒`, `${format(u.seconds)} seconds of eligible video this run`
      )));
    }
    if (estimated) {
      const e = u.estimate;
      notes.append(el('strong', estimateLabel(u) + ' · ' + estimated, 'pc-usage-value'));
      if (positive(e.raw)) section.append(el('div', t(
        `约 ${format(e.raw)} Token · 按材料中的文字、图像与判断估算`,
        `About ${format(e.raw)} tokens from review text, images and decisions`
      )));
      if (e.legacy) notes.append(el('div', t(
        '根据已保存的复核结果重建，可能含沿用的判断。原始提示、重试和部分画面缺失，不能与实测相加。',
        'Reconstructed from saved results, possibly including reused decisions. Original prompts, retries and some images are missing. Do not add to measured work.'
      )));
      else if (e.partial) notes.append(el('div', t(
        '部分材料缺失，仅估算可确认的部分。', 'Some evidence is missing. Only available material is estimated.'
      )));
      notes.append(el('div', t(
        'pc-payload-v1 按可见输入 + 5 × 输出估算工作量。不含隐藏上下文、缓存折扣或推理，不能推算费用。',
        'pc-payload-v1 approximates visible input + 5 × output. It omits hidden context, cache discounts and reasoning. It cannot predict cost.'
      ), 'pc-usage-note'));
      if (!partial) return;
    }
    if (!measured && !partial) {
      section.append(
        el('div', t(
          '本轮用量无法核实，匹配的留存信息也不足以在本地估算。这不影响复核结果。',
          'We couldn’t verify the counts or find enough matching data for a local estimate. This doesn’t affect the review results.'
        )),
        el('div', t(
          '普通助手分析需要 Codex 提供与本轮选片回复匹配的用量记录才能实测。Codex 可用 ChatGPT 账号或 API 密钥，但仅凭登录或密钥无法确认用量。',
          'For agent reviews, exact counts require a matching Codex record for each response used to make a decision. Codex can use a ChatGPT login or an API key, but neither proves usage.'
        ), 'pc-usage-note'),
        el('div', t(
          '直接调用 OpenAI API 时，可使用接口返回的用量。直接调用和本地估算都无需 Codex。',
          'Direct OpenAI API reviews can use the counts the API returns. Those counts and local estimates work without Codex.'
        ), 'pc-usage-note')
      );
      return;
    }
    if (partial) {
      if (index(u.recorded_index)) notes.append(el('strong',
        (simulated ? simulation : t('部分实测', 'Measured part')) + ' · ' + index(u.recorded_index), 'pc-usage-value'));
      section.append(el('div', t(
        '下列计数仅覆盖有记录的部分，不能推算整轮费用。',
        'Only recorded counts appear below. They cannot establish the cost of the full review.'
      )));
    }

    const unit = unitLabel(u.unit);
    const comparable = measured && unit && known(u.value);
    if (comparable) {
      const value = format(u.value);
      notes.append(el('strong', t(
        `参考指数 · ${unit} ${value} 加权单位`,
        `Reference index · ${value} weighted units ${unit}`
      ), 'pc-usage-value'));
    }

    const counts = el('dl');
    function count(label, n) {
      if (!known(n) && !u.efficiency) return;
      const pair = el('div');
      pair.append(el('dt', label), el('dd', fmt(n)));
      counts.append(pair);
    }
    count(t('输入', 'Input'), u.input);
    count(t('其中已缓存', 'Cached input'), u.cached);
    count(t('输出', 'Output'), u.output);
    count(t('其中用于推理', 'Reasoning output'), u.reasoning);
    count(partial ? t('已知 Token 数', 'Recorded tokens') : t('Token 总数', 'Total tokens'), u.raw);
    if (measured && !(comparable && u.unit === 'total') && known(u.weighted))
      notes.append(el('div', t('本轮加权单位 ', 'Weighted units this run ') + format(u.weighted)));
    if (measured && u.unit === 'photos') count(t('符合条件的照片', 'Eligible photos'), u.photos);
    if (measured && u.unit === 'video') count(t('原视频时长（秒）', 'Source video (seconds)'), u.seconds);
    if (counts.childElementCount) section.append(counts);
    if (!measured) return;

    if (comparable) notes.append(el('div', t(
      'pc-work-v1 = 未缓存输入 + 0.05 × 已缓存输入 + 5 × 输出。',
      'pc-work-v1 = uncached input + 0.05 × cached input + 5 × output.'
    ), 'pc-usage-note'));
  }
  window.reviewUsage = { t, renderEfficiency, renderUsage };
  document.dispatchEvent(new Event('review-language'));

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
    refresh(true);
    timer = setInterval(refresh, 3000);
  });
  let returnFocus;
  window.openReviewHelpTopic = (targetTopic = '', trigger) => {
    returnFocus = trigger;
    if (!dialog.open) dialog.showModal();
    current = null; topic = targetTopic || ''; preview = null; note.textContent = '';
    render();
    refresh(true);
    clearInterval(timer);
    timer = setInterval(refresh, 3000);
  };
  open.id = 'rh-open';
  open.setAttribute('aria-haspopup', 'dialog');
  const utils = header.querySelector('.wb-utils');
  if (utils) utils.append(open);
  else header.append(open);
  document.body.append(dialog);
  dialog.onclose = () => {
    clearInterval(timer);
    generation++;
    (returnFocus?.isConnected ? returnFocus : open).focus();
    returnFocus = null;
  };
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
    fresh: ['从头重新分析…', 'Reset & Analyze from Scratch…'],
    undo: ['恢复上次快照', 'Restore previous snapshot'],
    recover: ['恢复重置前的记录', 'Recover interrupted reset'],
  };

  const copy = (label, message, review = false, fresh = false) => button(label, async e => {
    const text = fresh ? message : '$is-photo-curator ' + message;
    const b = e.currentTarget;
    try {
      await navigator.clipboard.writeText(text);
      b.textContent = fresh ? t('已复制，请在新对话中发送', 'Copied. Send in a new chat')
        : t('已复制，请粘贴到对话', 'Copied. Paste in chat');
      window.pcDiagnostics?.record('copied');
    } catch {
      const field = el('textarea');
      field.readOnly = true;
      field.value = text;
      field.setAttribute('aria-label', label);
      b.replaceWith(field); field.focus(); field.select();
    }
  }, review ? 'rh-action rh-write' : 'rh-action');

  function promptFor() {
    const cmd = '1';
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

  async function refresh(reconnect = false) {
    if (busy || preview || (handoff?.ended && !reconnect)) return;
    const id = ++generation;
    try {
      const next = await api();
      if (id !== generation || !dialog.open) return;
      if (handoff) {
        const request = next.fresh_handoff;
        const phase = request?.sequence === handoff.sequence ? request.phase : 'replaced';
        current = next;
        if (phase !== handoff.phase || handoff.ended) {
          handoff.ended = false;
          handoff.phase = phase;
          render();
        }
        return;
      }
      const changed = !current || !!current.scan_issue !== !!next.scan_issue || ['run', 'phase', 'can_fresh', 'can_reset', 'can_undo'].some(k => current[k] !== next[k]);
      const usage = dialog.querySelector('.pc-usage');
      if (!changed && usage && JSON.stringify(usageFor(current.review_summary)) !== JSON.stringify(usageFor(next.review_summary))) {
        renderUsage(usage, next.review_summary);
      }
      current = next;
      if (changed) render(); else statusLine();
    } catch {
      if (id !== generation) return;
      if (handoff) handoff.ended = true;
      current = null;
      render();
    }
  }

  async function act(payload) {
    if (document.body.hasAttribute('data-audio-locked')) {
      note.textContent = t('正在分析声音，本文件夹暂时只读。', 'Audio analysis is running. This folder is temporarily read-only.');
      return;
    }
    if (busy) return;
    generation++;
    busy = true; note.textContent = '';
    const controls = [...dialog.querySelectorAll('button')];
    for (const control of controls) control.disabled = true;
    try {
      const result = await api(payload);
      if (payload.op === 'preview') {
        handoff = null;
        preview = { ...result, action: payload.action };
      }
      else if (result.phase === 'waiting') {
        preview = null;
        handoff = result;
      } else {
        preview = null; current = result; topic = 'resume';
        if (payload.op === 'confirm') {
          const query = result.phase === 'paused' ? '?curating=' + encodeURIComponent(result.run) : '?tab=curate';
          history.replaceState(null, '', location.pathname + query + '#review-help');
          location.reload();
          return;
        }
      }
      render();
      dialog.scrollTop = 0;
      body.querySelector('button')?.focus({ preventScroll: true });
    } catch (err) {
      preview = null;
      if (payload.action === 'fresh') {
        const errors = {
          installation: ['无法验证已安装的 v2.1 技能。请在对话中检查安装并重新打开工作台。', 'Could not verify the installed v2.1 skill. Check the installation in chat and reopen this folder.'],
          tools: ['缺少本机媒体工具，请在对话中检查。', 'Check the required local media tools in chat.'],
          busy: ['请等待当前操作结束后再试。', 'Wait for the current job to finish, then try again.'],
          expired: ['确认已过期。请重新核对文件夹并确认。', 'Confirmation expired. Review the folder and confirm again.'],
          replaced: ['另一窗口已更新请求。请先核对新对话的进度。', 'Another window updated the request. Check the new chat first.'],
          changed: ['文件夹、选片记录或声音设置已更改。请重新核对并确认。', 'The folder, review or sound preference changed. Review and confirm again.'],
        };
        note.textContent = t(...(errors[err.message] || [
          '无法确认请求。请核对文件夹、其他窗口和对话中的进度。',
          'Request unconfirmed. Check the folder, other tabs and your chat before retrying.'
        ]));
        render();
        return;
      }
      current = null;
      note.textContent = err.message === 'unfinished'
        ? t('请先完成照片分析。', 'Finish photo analysis first.')
        : t('操作未确认。请检查文件、进度和其他窗口后重试。', 'Action unconfirmed. Check files and progress, then retry.');
      render();
    } finally {
      busy = false;
      for (const control of controls) control.disabled = false;
    }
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
    const hint = s.scan_issue ? t(s.scan_issue.zh, s.scan_issue.en) : [count, age, safety].filter(Boolean).join(' · ');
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
        document.dispatchEvent(new Event('review-language'));
        render();
      }),
      button(t('关闭', 'Close'), () => dialog.close())
    );
    now.replaceChildren();
    body.replaceChildren();
    statusLine();
    if (current?.scan_issue && !handoff) {
      body.append(button(t('下载诊断包 (.zip)', 'Download diagnostics (.zip)'), () => window.pcDiagnostics?.download(), 'rh-action'));
      return;
    }
    const paragraph = (zh, english) => el('p', t(zh, english));
    const back = () => button(t('返回帮助', 'Back to Help'), () => {
      handoff = null;
      note.textContent = '';
      render();
      refresh();
    }, 'rh-action');
    if (handoff?.ended) {
      now.replaceChildren(el('strong', t('此页面已断开连接', 'This page is disconnected')));
      body.append(paragraph('先到新对话查看进度，使用其中的新链接。若确认未启动，请用选项 3 重新打开同一文件夹，再到帮助 → 从头重新分析获取新指令。',
        'Check the new chat for progress and use its latest link. If nothing started, reopen the same folder with option 3, then use Help → Reset & Analyze from Scratch for a new prompt.'),
        button(t('重新连接', 'Reconnect'), () => refresh(true), 'rh-action'), back());
      return;
    }
    if (handoff) {
      const renew = button(t('获取新指令', 'Get new prompt'), () =>
        act({ op: 'preview', action: 'fresh', replace: handoff.sequence }), 'rh-action rh-write');
      const issues = {
        not_started: ['指令已使用，分析未启动。请先结束播放或其他操作。', 'Prompt used, analysis did not start. Stop playback or finish other operations first.'],
        expired: ['指令已过期', 'Prompt expired'],
        changed: ['文件夹、选片记录或声音设置已更改', 'The folder, review or sound preference changed'],
        installation: ['安装版本已更改，请先核对安装', 'The installed version changed. Check the installation first.'],
        tools: ['请先检查本机媒体工具', 'Check local media tools first'],
      };
      if (handoff.phase === 'claimed' || handoff.phase === 'replaced') {
        now.replaceChildren(el('strong', handoff.phase === 'claimed'
          ? t('新对话已接手', 'New chat connected') : t('指令已被替换', 'Prompt replaced')));
        body.append(paragraph('请查看新对话中的进度或另一窗口中的最新指令。请勿重复启动。',
          'Check progress in the new chat or use the latest prompt in the other window. Do not start twice.'),
          back());
        return;
      }
      if (issues[handoff.phase]) {
        now.replaceChildren(el('strong', t(...issues[handoff.phase])));
        body.append(paragraph('这条指令没有清除记录。请核对当前文件夹，重新确认后复制新指令，在新对话中发送。',
          'This prompt did not clear your review. Check the folder, confirm again, then copy and send the new prompt in a new chat.'), renew, back());
        return;
      }
      now.replaceChildren(el('strong', t('等待新对话接手', 'Waiting for a new chat')));
      body.append(
        handoff.automatic
          ? paragraph('已请求 Orca 打开新对话。若未打开，请复制指令到本文件夹的新对话中发送。', 'Orca was asked to open a new chat. If it doesn’t open, send the prompt in a new chat for this folder.')
          : paragraph('复制指令，在有权访问此文件夹的本机 AI 助手中新建对话，粘贴并发送。请勿使用原对话。', 'Copy the prompt. Start a new chat in a local assistant with access to this folder, then paste and send it.'),
        copy(t('复制新对话指令', 'Copy prompt for new chat'), handoff.prompts[en ? 1 : 0], false, true),
        paragraph('请求 15 分钟内有效。新对话接手前，现有记录不变。开始后请在新打开的进度页查看，或使用对话里的链接。', 'The request expires in 15 minutes. Your review stays intact until the new chat starts the run. Follow progress in the new tab or use the link in chat.'),
        paragraph('若对话拒绝指令且未启动分析，可作废此指令并重新确认。', 'If chat rejected the prompt and no run started, invalidate it and confirm again.'),
        renew, back()
      );
      return;
    }
    // A replacement preview has its own verified scope. Reopening Help
    // can leave the status read pending until after the user clicks renew.
    if (!current && !preview) {
      body.append(
        button(t('重新连接', 'Reconnect'), refresh, 'rh-action'),
        copy(t('复制诊断指令', 'Copy diagnostic prompt'), t('导出选片诊断', 'export diagnostics'))
      );
      return;
    }
    const s = current;
    const ask = action => button(t(...actions[action]), () => act({ op: 'preview', action }), 'rh-action rh-write');
    if (preview) {
      const { action, photos, videos, choices, protected: held, token } = preview;
      if (action === 'fresh') {
        const audio = preview.audio ? t('声音分析已开启', 'Sound on') : t('声音分析已关闭', 'Sound off');
        const confirm = () => act({ op: 'confirm', action, token, language: en ? 'en' : 'zh' });
        now.replaceChildren(el('strong', t('从头分析此文件夹？', 'Analyze this folder from scratch?')),
          el('p', preview.folder, 'rh-folder'), el('span', 'v2.1 · ' + preview.revision + ' · ' + audio));
        body.append(
          el('h3', t('此操作无法撤销', 'This cannot be undone')),
          paragraph('此文件夹的上次分析、手动选择、反馈、编辑和旧审核快照都将永久清除。原片和已保存的导出文件不受影响。',
            'This permanently discards previous analysis, manual choices, feedback, edits and review snapshots for this folder. Originals and saved exports are unaffected.'),
          paragraph('新版规则将用于重新分析所有符合条件的原片，包括之前跳过或淘汰的素材。',
            'The installed skill will apply its current highlight rules to all eligible originals, including skipped and rejected items.'),
          preview.automatic
            ? paragraph('确认后，将请求 Orca 在本机为此文件夹打开新的 Codex 对话。新对话接手后才会清除旧记录。', 'Orca will request a new local Codex chat for this folder. Your review is cleared only when that chat starts the run.')
            : paragraph('确认后，请将指令复制到新对话中。新对话接手时才会清除旧记录。', 'After confirming, copy the prompt into a new chat. Your old review is cleared only when that chat starts the run.'),
          button(t('取消', 'Cancel'), () => { preview = null; render(); refresh(); body.querySelector('button')?.focus(); }, 'rh-action'),
          button(t('清除并从头分析', 'Reset & Analyze'), confirm, 'rh-confirm')
        );
        return;
      }
      const impact = {
        recommendations: ['用已有 AI 推荐替换照片保留/淘汰选择，不会重新分析。', 'Replace photo selections with existing AI recommendations without re-running analysis.'],
        reassess: ['重做照片、视频建议和事件分组。保留手动选择和受保护的剪辑。', 'Renew AI advice and event groups while keeping manual choices and protected edits.'],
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
    const active = s.can_pause || s.phase === 'pausing';
    if (s.can_fresh || active) {
      const section = el('div', '', 'rh-start');
      const start = ask('fresh');
      start.disabled = !s.can_fresh;
      section.append(start);
      if (active) section.append(paragraph('请先暂停或等待本轮分析结束。', 'Pause or finish the current review first.'));
      body.append(section);
    }
    if (s.can_pause) now.append(button(t('暂停分析', 'Pause analysis'), () => act({ op: 'pause', run: s.run }), 'rh-primary'));
    if (s.phase === 'paused') now.append(copy(t('复制继续指令', 'Copy resume prompt'), promptFor(), true));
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

    const stagesList = el('ol', '', 'rh-stages');
    const stageItems = [
      [
        '本机准备（零 Token）：',
        '在你的电脑上扫描原件指纹、提取离线 GPS、配对实况照片与 .AAE，生成编号拼图与视频关键帧。',
        'Local Prep (0 tokens): ',
        'Scans originals locally, extracts offline GPS, pairs Live Photos + .AAE sidecars, and renders numbered contact sheets and video keyframes.'
      ],
      [
        '逐批领取证据：',
        '按照片、实况原声、视频与事件拆成小批次逐批核对，本地随时落盘，大文件夹也可安全暂停续跑。',
        'Guided Batches: ',
        'Reviews bounded photo, Live Photo sound, video, and event batches with local checkpoints so large folders pause and resume safely.'
      ],
      [
        '共用选片标准（curation-v3）：',
        '照片做“去掉它是否遗憾”对比与质量观察；实况比对 9 帧最佳瞬间；视频核验三帧变化与完整对白（无声静景绝不淘汰）；事件按日与场景归类。',
        'Shared Editorial Rubric (curation-v3): ',
        'Applies the closest-alternative test and quality observations for photos, 9-frame Best Moment for Live Photos, 3-frame motion + complete speech for videos (silence never discards), and Day -> Event -> Scene -> Moment grouping.'
      ],
      [
        '本机硬门禁核验：',
        '自动拦截漏判照片、非法标签、未核验分组与分界、截断对白、缺帧高光和过度拆分；全部通过后才交付工作台，原件始终留在原处。',
        'Local Verification Gates: ',
        'Blocks skipped photos, invalid quality tags, unverified group/boundary checks, cut-off speech, under-evidenced highlights, and over-split events before unlocking the workbench while originals remain untouched.'
      ]
    ];
    for (const [zhHead, zhBody, enHead, enBody] of stageItems) {
      const li = el('li');
      li.append(el('strong', t(zhHead, enHead)), document.createTextNode(t(zhBody, enBody)));
      stagesList.append(li);
    }

    const verifyCard = el('div', '', 'rh-verify');
    verifyCard.dataset.helpVerify = 'true';
    const rs = s.review_summary;
    const hasProof = rs && (rs.verification?.passed || (rs.photos?.reviewed || 0) > 0 || (rs.videos?.grounded || 0) > 0);
    if (hasProof) {
      const vHead = el('div', '', 'rh-verify-head');
      const vPassed = !!rs.verification?.passed;
      const badge = el('span', vPassed
        ? t('本轮核验通过', 'Review run passed')
        : t('本轮核验未完成', 'Review run incomplete'), 'rh-verify-badge');
      vHead.append(el('span', t('文件夹核验记录', 'Folder review record')), badge);
      verifyCard.append(vHead);
      const ul = el('ul');
      const ph = rs.photos || {}, lp = rs.live_photos || {}, vd = rs.videos || {}, ev = rs.events || {};
      const reviewable = (vd.total || 0) - (vd.protected || 0);
      const coverage = [];
      if (reviewable) coverage.push(t(`已核验 ${vd.grounded ?? 0}/${reviewable} 条`, `${vd.grounded ?? 0}/${reviewable} checked`));
      if (vd.protected) coverage.push(t(`${vd.protected} 条沿用手动编辑`, `edits preserved on ${vd.protected}`));
      const lines = [
        t(
          `照片：已逐张查看 ${ph.reviewed ?? 0}/${ph.total ?? 0} 张（保留 ${ph.kept ?? 0} · 待淘汰 ${ph.discarded ?? 0} · 质量观察 ${ph.quality_tagged ?? 0} 张 · 同组复核 ${ph.groups_checked ?? 0} 组 · 相邻分界 ${ph.boundaries_checked ?? 0} 处）`,
          `Photos: reviewed ${ph.reviewed ?? 0}/${ph.total ?? 0} (kept ${ph.kept ?? 0}, discard ${ph.discarded ?? 0}, quality tagged ${ph.quality_tagged ?? 0}, groups checked ${ph.groups_checked ?? 0}, boundaries checked ${ph.boundaries_checked ?? 0})`
        ),
        t(
          `实况照片：共 ${lp.total ?? 0} 张（最佳瞬间建议 ${lp.best_moment_suggested ?? 0} 张 · 原声核对 ${lp.sound_reviewed ?? 0} 张）`,
          `Live Photos: ${lp.total ?? 0} total (${lp.best_moment_suggested ?? 0} Best Moment suggestions, ${lp.sound_reviewed ?? 0} sound reviewed)`
        ),
        vd.total && t(
          `视频：${coverage.join(' · ')}（三帧高光 ${vd.highlights ?? 0} 条 · 精选片段 ${vd.excerpts ?? 0} 条 · 无声静景保留 ${vd.silent_kept ?? 0} 条）`,
          `Videos: ${coverage.join(' · ')} (${vd.highlights ?? 0} highlights, ${vd.excerpts ?? 0} excerpts, ${vd.silent_kept ?? 0} silent kept)`
        ),
        t(
          `已记录事件：${ev.total_events ?? 0} 个（日常随拍 ${ev.daily_snapshots ?? 0} 个）`,
          `Recorded events: ${ev.total_events ?? 0} (${ev.daily_snapshots ?? 0} daily)`
        ),
        t(
          `本轮核验范围：${rs.scope === 'visual_and_sound' ? '画面 + 本机声音' : '仅画面'} · ${rs.storage_slot || '.photo-curator/v2.1'}`,
          `Review scope: ${rs.scope === 'visual_and_sound' ? 'Visual + Local Sound' : 'Visual only'} · ${rs.storage_slot || '.photo-curator/v2.1'}`
        ),
      ];
      for (const line of lines) if (line) ul.append(el('li', line));
      verifyCard.append(ul);
    } else {
      verifyCard.append(el('p', t(
        '当前文件夹尚未完成智能筛选；运行选项 1 后，这里会显示本轮的实际核验记录。',
        'This folder has not completed smart review yet. Run Option 1 to see its live verification counts here.'
      )));
    }

    const usage = el('section', '', 'pc-usage');
    renderUsage(usage, rs);
    verifyCard.append(usage);
    row('ai-how', 'AI 是如何给出这些建议的？', 'How does AI make these suggestions?',
      stagesList, verifyCard);
    row('pause', '怎样暂停或继续 AI 分析？', 'How do I pause or resume?',
      paragraph('分析中点击上方「暂停分析」，待状态变为「分析已暂停」后即可切换模型或稍后继续。',
        'Click Pause analysis and wait for confirmation before switching models or resuming later.'),
      ...(!active ? [copy(t('复制继续指令', 'Copy resume prompt'), promptFor(), true)] : []));
    row('reset', '重新评估或恢复审核', 'Reassess or restore a review',
      paragraph('恢复 AI 推荐仅重置照片选择。重新进行 AI 分析会保留手动选择和受保护的剪辑。只有这些操作可以恢复上次快照。',
        'Use AI photo picks resets photo selections. Reassess keeps manual choices and protected edits. Only these actions save a review snapshot.'),
      ...(s.can_reset ? [
        ...(s.recommended ? [ask('recommendations')] : []),
        ask('reassess'),
        ...(s.can_undo ? [ask('undo')] : []),
      ] : []));
    row('diag', '导出本地诊断包', 'Export local diagnostics',
      paragraph('包含步骤、耗时、用量统计与错误代码，不含照片、文件名或对话内容。',
        'Includes timings, usage counts and error codes. Excludes photos, file names and chats.'),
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
