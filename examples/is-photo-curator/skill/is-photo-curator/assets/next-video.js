(() => {
  const header = document.querySelector('body > header');
  const main = document.querySelector('#app');
  const base = location.pathname;

  const node = (tag, className, label) => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (label !== undefined) element.textContent = label;
    return element;
  };
  const links = () => {
    const nav = node('nav', 'video-links');
    for (const [label, href, active] of [['照片', deskUrl(), false], ['视频 Beta', deskUrl(true), true]]) {
      const link = node('a', '', label);
      link.href = href;
      link.addEventListener('click', event => {
        if (saving) event.preventDefault();
      });
      if (active) link.setAttribute('aria-current', 'page');
      nav.append(link);
    }
    return nav;
  };
  const stateRequest = () => fetch(base + 'video-state', {cache: 'no-store'}).then(response => {
    if (!response.ok) throw new Error('无法读取视频整理记录');
    return response.json();
  });

  let state;
  let filter = new URLSearchParams(location.search).get('view') || 'all';
  let saving = false;
  let message = '';
  const playbackSegments = new WeakMap();
  let activePreview;
  let hoverSkim;
  let returnFromDialog;
  const dialog = node('dialog', 'video-dialog');
  document.body.append(dialog);
  dialog.addEventListener('cancel', event => {
    if (saving && activePreview) event.preventDefault();
  });
  dialog.addEventListener('close', () => {
    const release = returnFromDialog;
    returnFromDialog = undefined;
    if (release) release();
    else dialog.querySelector('video')?.pause();
    dialog.replaceChildren();
  });
  const title = (name, explanation) => main.append(node('h1', '', name), node('p', 'muted', explanation));
  const statusOf = item => item.preview_unavailable ? 'review' : item.selection || item.visual_review?.recommendation || item.recommendation || 'review';
  const explain = item => item.visual_review?.reason || item.reason;
  const time = seconds => {
    const elapsed = Math.max(0, Math.floor(seconds || 0));
    const components = [Math.floor(elapsed / 60), elapsed % 60];
    if (elapsed >= 3600) components.splice(0, 1, Math.floor(elapsed / 3600), Math.floor(elapsed / 60) % 60);
    return components.map(value => String(value).padStart(2, '0')).join(':');
  };
  const detailedTime = seconds => {
    const ms = Math.round(seconds * 1000);
    return time(ms / 1000) + '.' + String(ms % 1000).padStart(3, '0').replace(/0{1,2}$/, '');
  };
  const inBounds = (segment, duration) => Number.isFinite(segment?.at) && Number.isFinite(segment.end)
    && segment.at >= 0 && segment.at < segment.end && segment.end <= duration;
  const confirmedHighlight = item => {
    const segment = item.segments?.highlight;
    return segment?.source === 'visual' && inBounds(segment, item.analysis?.duration) ? segment : null;
  };
  const highlightKinds = new Map([
    ['expression', '表情'], ['interaction', '互动'], ['memory', '纪念'], ['scenery', '光影与风景'], ['action', '动作'],
  ]);
  const discoveryKinds = {visual:'视觉', memory:'记忆', emotion:'情感', narrative:'叙事'};
  const discoveryOf = item => !item.preview_unavailable && item.analysis && item.segment_plan &&
    item.discovery?.key === item.segment_plan.key ? item.discovery : null;
  const strategies = {whole:'整段保留', excerpts:'精选保留', review:'建议复核', copy:'可考虑舍弃'};
  function retentionOf(item) {
    if (!item.analysis || item.preview_unavailable) return null;
    // Only an extra, byte-identical file with a retained peer can get this suggestion.
    if (state.status === 'review' && !state.round && item.recommendation === 'discard' && statusOf(item) === 'discard') {
      const group = state.groups.find(g => g.kind === 'exact' && g.ids.slice(1).includes(item.id));
      const original = group && state.items.find(other => other.id === group.ids[0]);
      if (original?.analysis && original.sha256 && original.sha256 === item.sha256 && statusOf(original) === 'keep') {
        return {mode:'copy', reason:'与组内首份文件完全相同。先确认要保留的那份，再决定如何处理这个副本。'};
      }
      return {mode:'review', reason:'这份文件仍在待删除列表，同组首份未确认保留。整理前请先核对，至少保留一份。'};
    }
    if (item.selection === 'review') return {mode:'review', reason:'你已将这段视频标记为待确认，原片留在原位。'};
    return discoveryOf(item)?.retention;
  }
  const secondsText = value => value < .1 ? '不足 0.1 秒' : Number(value.toFixed(1)) + ' 秒';
  const lengthOf = picks => picks.reduce((total, p) => total + p.end - p.at, 0);
  function currentPicks(item) {
    const review = discoveryOf(item);
    return (review?.picks || []).map(original => ({...original, ...review.trims?.[original.id], original}))
      .filter(pick => inBounds(pick, item.analysis.duration)).sort((a, b) => a.at - b.at);
  }
  function addAdvice(item, media, advice, detail) {
    const block = node('section', 'video-retention is-' + advice.mode);
    const line = node('div', 'video-retention-line');
    line.append(node('strong', '', strategies[advice.mode]));
    const duration = item.analysis.duration;
    const parts = ['原片 ' + secondsText(duration)];
    if (advice.mode === 'excerpts') {
      const selected = lengthOf(currentPicks(item));
      const fraction = 1 - selected / duration;
      parts.push('精选 ' + secondsText(selected));
      if (fraction > 0 && fraction < 1 && item.size > 0) {
        detail.append(node('p', '', '若只存精选，按原码率估计可少占 ' + size(item.size * fraction) + '。'));
      }
    }
    line.append(node('span', '', parts.join(' → ')));
    block.append(line, node('p', '', advice.reason));
    media.append(block);
  }
  const personalHighlight = item => ['expression', 'interaction', 'memory'].includes(confirmedHighlight(item)?.kind);
  function representative(item) {
    const {duration, skim_start, skim_seconds} = item.analysis;
    const segment = item.segments?.representative;
    if (inBounds(segment, duration)) return segment;
    // Older workspaces have a skim window and optional moments, without verified highlights.
    const legacy = item.visual_review?.moments?.find(moment => moment.kind === 'representative' && inBounds(moment, duration));
    if (legacy) return {...legacy, source: 'fallback'};
    const skim = {at: skim_start, end: Math.min(duration, skim_start + skim_seconds), source: 'fallback'};
    return inBounds(skim, duration) ? skim : null;
  }
  const asset = (item, name) => base + 'video-asset/' + item.id + '/' + name;
  const size = bytes => (bytes / 1048576).toFixed(1) + ' MiB';
  const button = (label, handler, className = '') => {
    const element = node('button', className, label);
    element.type = 'button';
    element.onclick = handler;
    return element;
  };

  const iconPaths = {
    play: 'M7 4.8a1 1 0 0 1 1.5-.86l12 7.2a1 1 0 0 1 0 1.72l-12 7.2A1 1 0 0 1 7 19.2Z',
    pause: 'M5 4h5v16H5zM14 4h5v16h-5z',
    muted: 'M3 9h4l5-4v14l-5-4H3z M16 10l5 5m0-5-5 5',
    volume: 'M3 9h4l5-4v14l-5-4H3z M16 9q3 3 0 6 M19 6q6 6 0 12',
    wave: 'M3 10v4m4-8v12m5-15v18m5-14v10m4-7v4',
    save: 'M12 3v12m-5-5 5 5 5-5 M4 15v5h16v-5',
    replay: 'M3 4v6h6M4 10a8 8 0 1 1 1 7',
    close: 'M5 5l14 14M5 19 19 5',
  };
  function setIcon(element, action) {
    if (element.dataset.icon === action) return;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', iconPaths[action]);
    if (action !== 'play' && action !== 'pause') {
      svg.setAttribute('fill', 'none');
      svg.setAttribute('stroke', 'currentColor');
      svg.setAttribute('stroke-width', '2');
      svg.setAttribute('stroke-linecap', 'round');
      svg.setAttribute('stroke-linejoin', 'round');
    }
    svg.append(path);
    element.replaceChildren(svg);
    element.dataset.icon = action;
  }

  function withIcon(control, action) {
    const icon = node('span');
    setIcon(icon, action);
    control.prepend(icon);
    return control;
  }

  async function postVideo(action, value) {
    const response = await fetch(base + 'video/' + action, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({...value, revision: state.revision}),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '操作失败');
    return result;
  }

  async function update(action, value = {}) {
    if (saving) return;
    saving = true;
    message = '';
    if (action === 'prepare') draw();
    try {
      state = await postVideo(action, value);
      if (action === 'done') {
        location.assign(deskUrl());
        return;
      }
      if (action === 'restore' && state.status === 'review') message = '已还原，视频已回到「独立视频」。';
    } catch (error) {
      message = error.message;
      state = await stateRequest().catch(() => state);
    } finally {
      saving = false;
      draw();
    }
  }

  function stopSkim() {
    if (!hoverSkim) return;
    const {timer, video} = hoverSkim;
    hoverSkim = null;
    clearTimeout(timer);
    if (video) {
      video.pause();
      video.removeAttribute('src');
      video.load();
      video.remove();
    }
  }

  function stopPreview() {
    stopSkim();
    if (!activePreview) return;
    const {video, timeline} = activePreview;
    activePreview = null;
    playbackSegments.delete(video);
    timeline.selectSegment(null);
    video.pause();
    video.removeAttribute('src');
    video.load();
    timeline.updatePosition(0);
  }

  function openDialog(titleText, content, release) {
    if (!release) stopPreview();
    returnFromDialog = release;
    dialog.replaceChildren();
    const heading = node('header');
    const close = button('', () => { if (!saving) dialog.close(); }, 'video-close');
    close.setAttribute('aria-label', '关闭');
    close.title = '关闭';
    setIcon(close, 'close');
    heading.append(node('strong', '', titleText), close);
    dialog.append(heading, content);
    dialog.showModal();
  }

  function cueSegment(video, segment) {
    playbackSegments.set(video, segment);
    if (video.readyState >= 1) video.currentTime = segment.at;
    video.dispatchEvent(new Event('reviewsegmentchange'));
  }

  // Hold one small local frame across the seek. Start the dissolve only
  // when the incoming image is ready. No second decoder or exported frame.
  function holdOutgoingFrame(video) {
    if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) return null;
    const scale = Math.min(1, 1080 / Math.max(video.videoWidth, video.videoHeight));
    const frame = node('canvas', 'video-dissolve');
    frame.width = Math.round(video.videoWidth * scale);
    frame.height = Math.round(video.videoHeight * scale);
    frame.setAttribute('aria-hidden', 'true');
    const context = frame.getContext('2d');
    if (!context) return null;
    try {
      context.drawImage(video, 0, 0, frame.width, frame.height);
    } catch {
      return null;
    }
    return frame;
  }

  function createPlayer(item, {at = 0, segment}) {
    const video = node('video');
    video.playsInline = true;
    video.preload = 'metadata';
    video.muted = true;
    if (segment) playbackSegments.set(video, segment);
    const start = () => {
      if (video.isConnected && !activePreview?.editOnly) video.play().catch(() => {});
    };
    video.addEventListener('loadedmetadata', () => {
      video.playbackRate = video.defaultPlaybackRate;
      // The user can switch segments while the preview is still loading.
      const initial = playbackSegments.get(video);
      const offset = initial?.at ?? at;
      if (offset > .02) {
        const target = Math.max(0, Math.min(offset, video.duration - .02));
        const playAtTarget = () => {
          if (playbackSegments.get(video) !== initial) {
            video.removeEventListener('seeked', playAtTarget);
            return;
          }
          if (!video.seeking && Math.abs(video.currentTime - target) < .12) {
            video.removeEventListener('seeked', playAtTarget);
            start();
          }
        };
        video.addEventListener('seeked', playAtTarget);
        video.addEventListener('canplay', () => {
          if (playbackSegments.get(video) !== initial) return;
          if (!video.seeking && Math.abs(video.currentTime - target) >= .12) video.currentTime = target;
          else playAtTarget();
        }, {once: true});
        video.currentTime = target;
        playAtTarget();
      } else {
        start();
      }
    }, {once: true});
    let pendingFrame;
    let outgoing;
    let heldFor;
    const clearTransition = () => {
      outgoing?.remove();
      outgoing = null;
      heldFor = null;
    };
    for (const event of ['pause', 'error', 'emptied']) {
      video.addEventListener(event, clearTransition);
    }
    video.addEventListener('reviewsegmentchange', () => {
      if (heldFor !== playbackSegments.get(video)) clearTransition();
    });
    const nextPick = limit => {
      const sequence = activePreview?.video === video && activePreview.sequence;
      const index = sequence ? sequence.indexOf(limit) : -1;
      return index >= 0 ? sequence[index + 1] : null;
    };
    const coverGap = limit => {
      const next = nextPick(limit);
      if (next && next.at - limit.end > .08 && heldFor !== next) {
        clearTransition();
        outgoing = holdOutgoingFrame(video);
        if (outgoing) {
          heldFor = next;
          video.after(outgoing);
        }
      }
      return next;
    };
    const revealIncoming = () => {
      const frame = outgoing;
      if (!frame || heldFor !== playbackSegments.get(video) || video.seeking || frame.getAnimations().length) return;
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) return clearTransition();
      const fade = frame.animate([{opacity: 1}, {opacity: 0}], {duration: 220, easing: 'ease-in-out', fill: 'forwards'});
      fade.onfinish = () => { if (frame === outgoing) clearTransition(); };
    };
    // A completed seek can precede presentation of the new video frame.
    if (!video.requestVideoFrameCallback) {
      video.addEventListener('seeked', () => requestAnimationFrame(revealIncoming));
    }
    const stopAtEnd = () => {
      const limit = playbackSegments.get(video);
      if (!limit || video.seeking || activePreview?.timeline.dragging || video.currentTime < limit.end) return;
      // Keep the same player running when jumping over an unselected gap.
      const next = !video.paused && coverGap(limit);
      if (next) {
        cueSegment(video, next);
        return;
      }
      video.pause();
      if (activePreview?.video === video) video.muted = activePreview.muted;
      if (video.currentTime > limit.end + .02) video.currentTime = limit.end;
    };
    const checkFrame = (_, {mediaTime}) => {
      pendingFrame = undefined;
      const limit = playbackSegments.get(video);
      if (limit && !video.seeking && mediaTime >= limit.at - .05 && mediaTime < limit.end) {
        if (outgoing) revealIncoming();
        // Cover the cut before currentTime catches up with the compositor.
        // Keep audio and the selected end time intact during this short hold.
        if (!video.paused && limit.end - mediaTime <= .08) coverGap(limit);
      }
      stopAtEnd();
      if (!video.paused && playbackSegments.has(video)) pendingFrame = video.requestVideoFrameCallback(checkFrame);
    };
    video.addEventListener('timeupdate', stopAtEnd);
    video.addEventListener('play', () => {
      const limit = playbackSegments.get(video);
      if (!limit) return;
      if (video.currentTime < limit.at - .02 || video.currentTime >= limit.end - .02) {
        const first = activePreview?.video === video && activePreview.sequence?.[0];
        cueSegment(video, first || limit);
      }
      if (video.requestVideoFrameCallback && pendingFrame === undefined) {
        pendingFrame = video.requestVideoFrameCallback(checkFrame);
      }
    });
    video.addEventListener('pause', () => {
      if (pendingFrame !== undefined) video.cancelVideoFrameCallback(pendingFrame);
      pendingFrame = undefined;
    });
    video.src = asset(item, 'play.mp4');
    return video;
  }

  function fitPreview(preview, width, height) {
    if (width <= 0 || height <= 0) return;
    const lane = preview.element.closest('.video-lane');
    if (!lane) return;
    lane.style.setProperty('--video-preview-aspect', width / height);
    preview.setOrientation(width < height);
  }

  function seekPreview(item, preview, timeline, at, resume = true) {
    timeline.updatePosition(at);
    if (!dialog.open) return openPlayer(item, preview, timeline, {at});
    const {video} = activePreview;
    video.muted = activePreview.muted;
    // An explicit seek always leaves the excerpt, even inside its boundaries.
    activePreview.editOnly = false;
    activePreview.sequence = undefined;
    playbackSegments.delete(video);
    video.dispatchEvent(new Event('reviewsegmentchange'));
    video.currentTime = Math.max(0, Math.min(at, item.analysis.duration - .02));
    if (resume && video.paused) video.play().catch(() => {});
  }

  function playSegment(item, preview, timeline, segment, listen = false, sequence) {
    if (!dialog.open) return openPlayer(item, preview, timeline, {at: segment.at, segment, sequence});
    const {video} = activePreview;
    video.pause();
    video.muted = listen ? false : activePreview.muted;
    activePreview.editOnly = false;
    activePreview.sequence = sequence;
    video.defaultPlaybackRate = 1;
    video.playbackRate = 1;
    cueSegment(video, segment);
    if (video.readyState >= 1) video.play().catch(() => {});
  }

  function openPlayer(item, preview, timeline, options) {
    stopPreview();
    const video = createPlayer(item, options);
    activePreview = {preview, video, timeline, muted: true, sequence: options.sequence};
    timeline.updatePosition(options.at);
    timeline.selectSegment(options.segment);
    video.addEventListener('reviewsegmentchange', () => {
      const segment = playbackSegments.get(video);
      timeline.selectSegment(segment);
      if (segment) timeline.updatePosition(segment.at);
    });
    video.addEventListener('timeupdate', () => {
      if (activePreview?.video === video && !timeline.dragging && !video.seeking) {
        timeline.updatePosition(video.currentTime);
      }
    });
    const placeholder = document.createComment('video timeline');
    timeline.before(placeholder);
    const content = node('div', 'video-expanded');
    const error = node('span', 'video-preview-error');
    error.setAttribute('role', 'status');
    video.addEventListener('error', () => {
      if (video.isConnected && video.getAttribute('src')) error.textContent = '播放失败';
    });
    const controls = node('div', 'video-segment-controls');
    const toggle = button('', () => {
      if (video.paused) video.play().catch(() => {});
      else video.pause();
    }, 'video-play-toggle');
    const mute = button('', () => { activePreview.muted = video.muted = !video.muted; }, 'video-mute');
    mute.disabled = !item.analysis.has_audio;
    const speed = node('select', 'video-speed');
    speed.setAttribute('aria-label', '播放倍速');
    for (const value of [1, 2, 4, 8]) {
      const option = node('option', '', value + '×');
      option.value = value;
      speed.append(option);
    }
    speed.onchange = () => {
      video.defaultPlaybackRate = Number(speed.value);
      video.playbackRate = video.defaultPlaybackRate;
    };
    const {picks, cue, highlight} = preview;
    const mode = node('span', 'video-mode');
    const progress = node('span', 'video-progress');
    const full = button('全片播放', () => seekPreview(item, preview, timeline, 0));
    const replay = withIcon(button(picks.length ? '重播精选' : '重播片段', () => {
      const first = picks[0] || highlight || preview.sample;
      playSegment(item, preview, timeline, first, false, picks.length > 1 ? picks : undefined);
    }), 'replay');
    controls.append(toggle, mute, speed);
    if (cue) {
      const sound = button('声音亮点', () => playSegment(item, preview, timeline, cue, true), 'video-sound-pick');
      sound.dataset.at = cue.at;
      sound.dataset.end = cue.end;
      sound.title = time(cue.at) + '–' + time(cue.end) + ' 音量上升，临时开启声音试听，不会加入精选。';
      controls.append(withIcon(sound, 'wave'));
    }
    const actions = node('div', 'video-play-actions');
    actions.append(replay, full);
    controls.append(progress, actions);
    const editor = picks.length && state.status === 'review' && !state.round && !state.archive_active
      ? addExcerptEditor(item, preview, timeline, video, actions) : null;
    const phases = node('div', 'video-phase-actions');
    phases.setAttribute('role', 'group');
    phases.setAttribute('aria-label', '高光关键画面');
    let previousPhaseKey;
    const sync = () => {
      const segment = playbackSegments.get(video);
      setIcon(toggle, video.paused ? 'play' : 'pause');
      toggle.title = video.paused ? '播放' : '暂停';
      toggle.setAttribute('aria-label', toggle.title);
      setIcon(mute, video.muted ? 'muted' : 'volume');
      mute.title = mute.disabled ? '没有音轨' : video.muted ? '开启声音' : '静音';
      mute.setAttribute('aria-label', mute.title);
      speed.value = video.playbackRate;
      replay.hidden = !picks.length && !highlight && !preview.sample;
      const index = picks.indexOf(segment);
      const sequence = activePreview?.sequence && index >= 0;
      mode.textContent = sequence ? '精选连播 · ' + (index + 1) + '/' + picks.length
        : !segment ? '全片播放' : segment === cue ? '声音亮点' : index >= 0 ? '精选片段'
          : segment === highlight ? '高光时刻' : '快速预览';
      const total = sequence ? lengthOf(picks) : segment ? segment.end - segment.at : item.analysis.duration;
      const elapsed = (sequence ? lengthOf(picks.slice(0, index)) : 0) + video.currentTime - (segment?.at || 0);
      progress.textContent = (sequence ? '精选 ' : '') + Math.min(total, Math.max(0, elapsed)).toFixed(1) + ' / ' + total.toFixed(1) + ' 秒';
      editor?.select(index);
      const phaseKey = segment && [segment.at, segment.end, segment === highlight, index].join('/');
      if (phaseKey !== previousPhaseKey) {
        previousPhaseKey = phaseKey;
        phases.replaceChildren();
        const frames = highlight && segment && segment.at <= highlight.at && segment.end >= highlight.end &&
          (index >= 0 || segment === highlight) ? highlight.phases : [];
        for (const frame of frames || []) {
          phases.append(button(detailedTime(frame.at) + ' ' + frame.label, () => {
            if (video.readyState < 1) return;
            video.currentTime = frame.at;
            timeline.updatePosition(frame.at);
            video.play().catch(() => {});
          }, 'video-phase'));
        }
      }
    };
    const events = ['timeupdate', 'play', 'pause', 'ended', 'seeked', 'volumechange', 'ratechange', 'reviewsegmentchange'];
    for (const name of events) video.addEventListener(name, sync);
    const stage = node('div', 'video-stage');
    stage.append(video);
    content.append(stage, error, controls, timeline, phases);
    sync();
    openDialog(item.visual_review?.event || preview.name, content, () => {
      for (const name of events) video.removeEventListener(name, sync);
      placeholder.replaceWith(timeline);
      if (activePreview?.video === video) stopPreview();
      else video.pause();
      editor?.release();
    });
    dialog.querySelector('header strong').after(mode);
  }

  function previewCover(frames, segment) {
    if (segment?.poster) return segment.poster;
    const middle = frames[Math.floor(frames.length / 2)];
    if (!segment) return middle.file;
    const center = (segment.at + segment.end) / 2;
    return frames.reduce((closest, frame) =>
      Math.abs(frame.at - center) < Math.abs(closest.at - center) ? frame : closest, middle).file;
  }

  // Keep the displayed intervals separate from the observation and its sampled frames.
  function addExcerptEditor(item, preview, timeline, video, actions) {
    const {picks} = preview;
    const {duration} = item.analysis;
    const identity = {id:item.id, key:item.discovery.key, sha256:item.sha256};
    const axis = timeline.querySelector('.video-axis');
    const band = node('div', 'video-trim');
    const toolbar = node('div', 'video-trim-note');
    const hint = node('span');
    const notice = node('div', 'video-export-note');
    notice.setAttribute('role', 'status');
    const reset = button('恢复推荐', () => {
      const pick = picks[index];
      const previous = {at:pick.at, end:pick.end};
      Object.assign(pick, {at:pick.original.at, end:pick.original.end});
      commit(pick, previous, true);
    });
    reset.title = '只恢复当前片段的推荐起止时间';
    toolbar.append(node('strong', '', '原片时间轴'), hint, reset);
    timeline.prepend(notice, toolbar);
    axis.append(band);
    const save = withIcon(button('保存精选', exportVideo, 'primary video-export'), 'save');
    actions.append(save);
    let index = -1;
    let drag;
    let changed = false;

    // Only the expanded editor owns these targets. The scrubber underneath
    // remains available in the gaps and everywhere on the collapsed card.
    const targets = picks.map((pick, i) => {
      const target = button('', () => {
        if (saving || drag || activePreview?.video !== video) return;
        activePreview.editOnly = true;
        activePreview.sequence = undefined;
        video.pause();
        video.muted = activePreview.muted;
        cueSegment(video, pick);
      }, 'video-edit-pick');
      target.title = '调整第 ' + (i + 1) + ' 段精选';
      target.setAttribute('aria-label', target.title);
      timeline.rangeFor(pick).append(target);
      return target;
    });

    function busy(value) {
      saving = value;
      for (const target of targets) target.disabled = value;
      dialog.querySelector('.video-close').disabled = reset.disabled = save.disabled = value;
      band.classList.toggle('busy', value);
    }
    function report(text, error = false) {
      notice.textContent = text;
      notice.classList.toggle('is-error', error);
    }
    async function exportVideo() {
      if (saving || drag) return;
      busy(true);
      report('正在本机保存 ' + picks.length + ' 段精选，共 ' + secondsText(lengthOf(picks)) + '…');
      try {
        const intervals = picks.map(p => [p.at, p.end]);
        const result = await postVideo('export', {...identity, intervals});
        report('已保存至 ' + result.path + ' · 原片未改动');
      } catch (error) {
        report(error.message || '未能确认保存结果，请检查精选视频目录。', true);
      } finally {
        busy(false);
      }
    }

    async function commit(pick, previous, restore = false) {
      busy(true);
      report('');
      timeline.paint(pick);
      playSegment(item, preview, timeline, pick);
      paint();
      try {
        state = await postVideo('trim', {...identity, pick:pick.id, at:pick.at, end:pick.end, reset:restore});
        changed = true;
      } catch (error) {
        Object.assign(pick, previous);
        timeline.paint(pick);
        video.pause();
        report('未能确认区间，请刷新核对。' + error.message, true);
      } finally {
        busy(false);
        paint();
      }
    }

    function limits(key) {
      const p = picks[index];
      const before = picks[index - 1], after = picks[index + 1];
      const minimum = Math.min(.2, p.original.end - p.original.at);
      return key === 'at'
        ? [before ? Math.max(before.end, before.original.end) : 0, p.end - minimum]
        : [p.at + minimum, after ? Math.min(after.at, after.original.at) : duration];
    }
    function change(pick, key, seconds) {
      const [min, max] = limits(key);
      pick[key] = Math.min(max, Math.max(min, Math.round(seconds * 10) / 10));
      timeline.paint(pick);
      paint();
    }
    function makeHandle(key) {
      const start = key === 'at';
      const handle = node('span', 'video-trim-handle video-trim-' + (start ? 'start' : 'end'));
      handle.tabIndex = 0;
      handle.setAttribute('role', 'slider');
      handle.setAttribute('aria-label', start ? '精选开始时间' : '精选结束时间');
      handle.title = '拖动调整，或用左右方向键微调 0.1 秒';
      handle.onpointerdown = event => {
        if (saving || drag || !event.isPrimary || event.button !== 0) return;
        event.preventDefault();
        const pick = picks[index];
        drag = {id:event.pointerId, x:event.clientX, pick, previous:{at:pick.at, end:pick.end}};
        timeline.dragging = true;
        handle.focus({preventScroll:true});
        video.pause();
        handle.setPointerCapture(event.pointerId);
        handle.classList.add('dragging');
      };
      handle.onpointermove = event => {
        if (drag?.id !== event.pointerId) return;
        const shift = (event.clientX - drag.x) / axis.getBoundingClientRect().width * duration;
        change(drag.pick, key, drag.previous[key] + shift);
        const at = drag.pick[key];
        timeline.updatePosition(at);
        if (video.readyState) video.currentTime = Math.min(at, video.duration - .02);
      };
      handle.onpointerup = handle.onpointercancel = handle.onlostpointercapture = event => {
        if (drag?.id !== event.pointerId) return;
        const {pick, previous} = drag;
        drag = null;
        timeline.dragging = false;
        handle.classList.remove('dragging');
        if (event.type === 'pointerup' && previous[key] !== pick[key]) {
          commit(pick, previous);
        } else {
          Object.assign(pick, previous);
          timeline.paint(pick);
          paint();
        }
      };
      handle.onkeydown = event => {
        const step = {ArrowLeft:-1, ArrowRight:1, ArrowDown:-1, ArrowUp:1}[event.key];
        if (!step) return;
        event.preventDefault();
        if (saving || drag) return;
        const pick = picks[index];
        const previous = {at:pick.at, end:pick.end};
        change(pick, key, pick[key] + step / 10);
        if (previous[key] !== pick[key]) commit(pick, previous);
      };
      band.append(handle);
      return handle;
    }
    const handles = {at:makeHandle('at'), end:makeHandle('end')};
    function paint() {
      const pick = picks[index];
      band.hidden = !pick;
      reset.hidden = !pick || (pick.at === pick.original.at && pick.end === pick.original.end);
      save.title = '保存全部 ' + picks.length + ' 段精选，共 ' + secondsText(lengthOf(picks)) + '，保留原声';
      targets.forEach((target, i) => target.setAttribute('aria-pressed', String(i === index)));
      if (!pick) {
        hint.textContent = '点击绿色片段，调整起止时间';
        return;
      }
      band.style.left = pick.at / duration * 100 + '%';
      band.style.width = (pick.end - pick.at) / duration * 100 + '%';
      hint.textContent = detailedTime(pick.at) + ' – ' + detailedTime(pick.end) + ' · 点绿条选段，拖两端调整';
      for (const [key, handle] of Object.entries(handles)) {
        const [min, max] = limits(key);
        handle.setAttribute('aria-valuemin', min);
        handle.setAttribute('aria-valuemax', max);
        handle.setAttribute('aria-valuenow', pick[key]);
        handle.setAttribute('aria-valuetext', detailedTime(pick[key]));
        handle.dataset.time = detailedTime(pick[key]);
      }
    }
    paint();
    return {
      select(next) {
        if (drag || index === next) return;
        index = next;
        paint();
      },
      release() {
        for (const target of targets) target.remove();
        band.remove();
        toolbar.remove();
        notice.remove();
        if (changed || drag) draw();
      },
    };
  }

  function playbackPlan(item) {
    const review = discoveryOf(item);
    const {duration} = item.analysis;
    const picks = currentPicks(item);
    const cue = inBounds(review?.sound, duration) ? review.sound : null;
    const highlight = confirmedHighlight(item);
    // Only a complete match can replace the distinct highlight. Keep the
    // original ranges intact for playback, size estimates and annotations.
    const covered = highlight && picks.find(pick => pick.at <= highlight.at && pick.end >= highlight.end);
    const rows = highlight && !covered ? [...picks, highlight].sort((a,b) => a.at - b.at) : picks;
    return {picks, rows, cue, highlight, sample: representative(item)};
  }

  function makePreview(item, cover, timeline, plan, setOrientation) {
    const element = node('div', 'video-preview');
    const {picks, highlight, sample} = plan;
    const first = picks[0] || highlight || sample;
    const label = picks.length > 1 ? '连播精选 · ' + picks.length + ' 段'
      : picks.length ? '播放精选' : highlight ? '播放高光' : '快速预览';
    const screen = button('', () => {
      if (first) playSegment(item, preview, timeline, first, false, picks.length > 1 ? picks : undefined);
      else openPlayer(item, preview, timeline, {at: 0});
    }, 'video-preview-screen');
    screen.title = label + ' · 放大播放';
    screen.setAttribute('aria-label', label + ' ' + item.name);
    screen.setAttribute('aria-haspopup', 'dialog');
    const icon = node('span', 'video-preview-play');
    icon.setAttribute('aria-hidden', 'true');
    setIcon(icon, 'play');
    const preview = {...plan, element, name: item.name, setOrientation};
    const poster = node('span', 'video-preview-poster');
    const image = node('img');
    image.alt = '';
    image.loading = 'lazy';
    image.addEventListener('load', () => fitPreview(preview, image.naturalWidth, image.naturalHeight), {once: true});
    image.src = asset(item, cover);
    poster.append(image);
    screen.append(poster, icon);
    // Hover is a separate silent peek. It never steals an active playhead.
    screen.addEventListener('pointerenter', event => {
      if (event.pointerType !== 'mouse' || activePreview || dialog.open ||
          matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      stopSkim();
      hoverSkim = {timer: setTimeout(() => {
        if (!screen.isConnected || !screen.matches(':hover') || activePreview || dialog.open) return;
        const skim = node('video', 'video-skim');
        hoverSkim.video = skim;
        skim.playsInline = skim.muted = true;
        skim.setAttribute('aria-hidden', 'true');
        skim.src = asset(item, 'skim.mp4');
        poster.append(skim);
        const release = () => { if (hoverSkim?.video === skim) stopSkim(); };
        skim.addEventListener('ended', release, {once: true});
        skim.play().catch(release);
      }, 320)};
    });
    screen.addEventListener('pointerleave', stopSkim);
    element.append(screen);
    return preview;
  }

  function addPassages(item, preview, timeline, detail, media) {
    const {rows, picks, highlight, cue, sample} = preview;
    const markers = new Map();
    const list = node('div', 'video-discovery-list');
    list.setAttribute('role', 'group');
    list.setAttribute('aria-label', '点击单段回看');
    for (const pick of rows) {
      const label = pick === highlight ? pick.reason || pick.label || '高光时刻' : pick.reason;
      const number = pick === highlight ? '' : String(picks.indexOf(pick) + 1).padStart(2, '0');
      const original = pick.original || pick;
      const stamp = detailedTime(original.at) + '–' + detailedTime(original.end);
      const action = button('', () => playSegment(item, preview, timeline, pick), 'video-discovery-pick');
      if (pick !== highlight) action.dataset.discoveryId = pick.id;
      action.append(node('span', 'video-pick-index', number));
      const text = node('span', 'video-pick-title', label);
      if (pick === highlight && picks.length) text.append('（不计入精选）');
      const length = node('time');
      action.append(text, length);
      list.append(action);
      markers.set(pick, {action, length, text, number, label});
      if (pick === highlight) continue;
      const basis = {narrative:'动作前后发生了什么', visual:'光线和构图有什么看点',
        memory:'哪些日常细节值得回看，意义由你判断', emotion:'前后表情或互动有什么变化'};
      const marks = (pick.times || []).map(detailedTime);
      detail.append(node('p', '', ['推荐区间 ' + stamp, pick.use, discoveryKinds[pick.kind], basis[pick.kind],
        marks.length ? '取样 ' + marks.join(' / ') : ''].filter(Boolean).join(' · ')));
    }
    if (rows.length) timeline.append(list);
    if (highlight) {
      detail.append(node('p', 'video-evidence', ['高光', highlightKinds.get(highlight.kind),
        detailedTime(highlight.at) + '–' + detailedTime(highlight.end), highlight.reason || highlight.label].filter(Boolean).join(' · ')));
    }
    if (sample && (!rows.length || item.segments?.feedback_override) && sample.label) {
      detail.append(node('p', 'is-representative', '预览依据 · ' + sample.label));
    }
    if (!rows.length && discoveryOf(item)?.note) detail.append(node('p', '', item.discovery.note));
    timeline.paint = pick => {
      const {action, length, text, number, label} = markers.get(pick);
      const star = highlight && pick.at <= highlight.at && pick.end >= highlight.end;
      action.classList.toggle('is-highlight', !!star);
      const icon = text.querySelector('.video-pick-star');
      if (star && !icon) text.prepend(node('span', 'video-pick-star', '★'));
      if (!star && icon) icon.remove();
      const stamp = detailedTime(pick.at) + '–' + detailedTime(pick.end);
      action.dataset.at = pick.at;
      action.dataset.end = pick.end;
      action.title = '单独播放 · ' + stamp;
      action.setAttribute('aria-label', [number && '播放第 ' + number + ' 段', star && '高光', label, stamp].filter(Boolean).join(' · '));
      length.textContent = secondsText(pick.end - pick.at);
      timeline.paintRange(pick);
    };
    for (const pick of rows) timeline.paint(pick);
    timeline.selectSegment = current => {
      for (const [segment, marker] of markers) marker.action.setAttribute('aria-current', String(segment === current));
    };

    // Comment mode still needs precise targets for the underlying decisions.
    const targets = node('div', 'video-annotation-targets');
    for (const [segment, type, name] of [[sample, 'is-representative', '批注预览'],
      [highlight, 'is-highlight', '批注高光'], [cue, 'video-sound-pick', '批注原声']]) {
      if (!segment) continue;
      const target = button(name, null, type);
      target.dataset.at = segment.at;
      target.dataset.end = segment.end;
      targets.append(target);
    }
    if (targets.childElementCount) media.append(targets);
  }

  function addMedia(item, media, setOrientation, detail) {
    const {frames, duration} = item.analysis;
    const regularFrames = frames.filter(frame => !frame.label);
    const stripFrames = regularFrames.length ? regularFrames : frames;
    const plan = playbackPlan(item);
    const timeline = node('div', 'video-timeline');
    const cover = previewCover(stripFrames, plan.sample);
    const preview = makePreview(item, cover, timeline, plan, setOrientation);
    const axis = node('div', 'video-axis');
    const ruler = node('div', 'video-ruler');
    const position = node('output', 'video-position', '00:00');
    const marks = node('div', 'video-marks');
    const interval = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800].find(value => value >= duration / 6);
    for (let second = 0; second < duration && interval; second += interval) {
      const mark = node('time', '', time(second));
      mark.style.left = second / duration * 100 + '%';
      marks.append(mark);
    }
    const track = node('div', 'video-ruler-track');
    const ranges = new Map();
    for (const segment of plan.rows) {
      const range = node('span', 'video-highlight-range' + (segment === plan.highlight ? ' is-highlight' : ''));
      ranges.set(segment, range);
      track.append(range);
    }
    timeline.rangeFor = pick => ranges.get(pick);
    timeline.paintRange = pick => {
      const range = ranges.get(pick);
      range.style.left = pick.at / duration * 100 + '%';
      range.style.width = (pick.end - pick.at) / duration * 100 + '%';
    };
    const scrub = node('input');
    scrub.type = 'range';
    scrub.min = 0;
    scrub.max = duration;
    scrub.step = '.01';
    scrub.value = 0;
    scrub.setAttribute('aria-label', item.name + ' 时间轴');
    timeline.updatePosition = at => {
      const value = Math.max(0, Math.min(duration, at));
      scrub.value = value;
      position.textContent = time(value) + ' / ' + time(duration);
      axis.style.setProperty('--playhead', value / duration * 100 + '%');
      axis.classList.toggle('has-playhead', value > .02 || activePreview?.preview === preview);
    };
    scrub.onpointerdown = () => { timeline.dragging = true; };
    scrub.onpointerup = scrub.onpointercancel = () => { timeline.dragging = false; };
    scrub.oninput = () => timeline.updatePosition(Number(scrub.value));
    scrub.onchange = () => seekPreview(item, preview, timeline, Number(scrub.value));
    track.append(scrub);
    ruler.append(marks, track);

    const film = node('div', 'video-film');
    for (const [index, frame] of stripFrames.entries()) {
      const start = index === 0 ? 0 : (stripFrames[index - 1].at + frame.at) / 2;
      const end = index === stripFrames.length - 1 ? duration : (frame.at + stripFrames[index + 1].at) / 2;
      const thumbnail = node('img');
      thumbnail.alt = '';
      thumbnail.draggable = false;
      thumbnail.loading = 'lazy';
      thumbnail.src = asset(item, frame.file);
      const label = time(frame.at);
      const jump = button('', () => seekPreview(item, preview, timeline, frame.at), 'video-frame');
      jump.dataset.at = frame.at;
      jump.style.flexBasis = (end - start) / duration * 100 + '%';
      jump.setAttribute('aria-label', '跳到 ' + label);
      jump.append(thumbnail, node('time', '', label));
      film.append(jump);
    }
    let dragStart;
    let resume;
    const positionAt = event => {
      const bounds = film.getBoundingClientRect();
      return Math.max(0, Math.min(duration, (event.clientX - bounds.left) / bounds.width * duration));
    };
    film.addEventListener('pointerdown', event => {
      if (event.isPrimary && event.button === 0) dragStart = event.clientX;
    });
    film.addEventListener('pointermove', event => {
      if (dragStart === undefined || !event.isPrimary) return;
      if (!timeline.dragging) {
        if (Math.abs(event.clientX - dragStart) < 5) return;
        timeline.dragging = true;
        film.setPointerCapture(event.pointerId);
        if (activePreview?.preview === preview && !playbackSegments.has(activePreview.video)) {
          resume = !activePreview.video.paused;
          activePreview.video.pause();
        }
      }
      const at = positionAt(event);
      timeline.updatePosition(at);
      if (activePreview?.preview === preview && !playbackSegments.has(activePreview.video) && activePreview.video.readyState >= 1) {
        activePreview.video.currentTime = Math.min(at, activePreview.video.duration - .02);
      }
    });
    film.addEventListener('pointerup', event => {
      dragStart = undefined;
      if (!timeline.dragging) return;
      timeline.dragging = false;
      seekPreview(item, preview, timeline, positionAt(event), resume);
      resume = false;
    });
    film.addEventListener('pointerleave', () => {
      if (!timeline.dragging) dragStart = undefined;
    });
    film.addEventListener('pointercancel', () => {
      dragStart = undefined;
      timeline.dragging = false;
      if (resume && activePreview?.preview === preview) activePreview.video.play().catch(() => {});
      resume = false;
    });
    axis.append(ruler, film, node('div', 'video-playhead'));
    timeline.append(axis, position);
    addPassages(item, preview, timeline, detail, media);
    timeline.updatePosition(0);
    const lane = node('div', 'video-lane');
    lane.append(preview.element, timeline);
    media.append(lane);
  }

  function card(item) {
    const decision = statusOf(item);
    const row = node('article', 'card video-row' + (decision === 'keep' ? ' kept' : ''));
    row.dataset.feedbackId = item.id;
    const media = node('div', 'video-media');
    const meta = node('div', 'video-meta');
    const advice = retentionOf(item);
    const detail = node('details', 'video-pick-basis');
    detail.append(node('summary', '', '查看详情'));
    const event = item.visual_review?.event;
    meta.append(node('h3', 'video-event', event || item.name));
    if (advice) addAdvice(item, meta, advice, detail);
    const analysis = item.preview_unavailable ? null : item.analysis;
    const dimensions = node('span', 'video-dimensions');
    const describeOrientation = portrait => {
      const [large, small] = [analysis.width, analysis.height].sort((a, b) => b - a);
      dimensions.textContent = portrait ? small + ' × ' + large : large + ' × ' + small;
    };
    if (analysis) {
      describeOrientation(analysis.width < analysis.height);
      addMedia(item, media, describeOrientation, detail);
    } else {
      media.append(node('p', 'muted', '此文件暂无可播放预览'));
    }
    const filename = node('div', 'filename', item.name);
    filename.title = item.name;
    if (event) detail.append(filename);
    const duration = analysis && !advice ? secondsText(analysis.duration) + ' · ' : '';
    const description = node('p', 'muted', duration + size(item.size || 0) + (analysis ? ' · ' : ''));
    if (analysis) description.append(dimensions);
    detail.append(description);
    const badge = decision === 'discard' ? ['discard', '建议删'] : decision === 'keep' ? ['', '建议保留'] : ['warn', '待确认'];
    const fileStatus = {keep:'原片保留', review:'原片待确认', discard:'原片待删除'};
    if (!advice || decision !== 'keep' || state.status !== 'review') {
      meta.append(node('span', 'badge ' + badge[0], advice ? fileStatus[decision] :
        item.selection ? ({keep:'已选保留', review:'待确认', discard:'已选待删除'})[decision] : badge[1]));
    }
    if (item.preview_unavailable) {
      meta.append(node('p', '', '原片或预览状态已改变，暂缓移动。请核对文件后重新生成预览。'));
    } else if (item.selection && decision !== (item.visual_review?.recommendation || item.recommendation)) {
      meta.append(node('p', 'muted', '已覆盖原建议 · ' + explain(item)));
    } else if (!advice || item.feedback_text) {
      meta.append(node('p', '', explain(item)));
    }
    const assessment = item.segments?.assessment;
    if (analysis && assessment && item.segment_plan && item.segments.review_key === item.segment_plan.key) {
      const highlight = confirmedHighlight(item);
      const evidence = node('div', 'video-evidence');
      if (highlight) {
        for (const phase of highlight.phases) {
          evidence.append(node('p', '', detailedTime(phase.at) + ' · ' + phase.label));
        }
      } else {
        const fallback = assessment.outcome === 'no_candidate' ? '没有找到可连续比较的片段。'
          : assessment.outcome === 'insufficient_context' ? '缺少同一时刻的前后对照。' : '现有画面不足以确认独特变化。';
        evidence.append(node('p', '', assessment.note || fallback));
      }
      if (highlight && assessment.note) evidence.append(node('p', '', assessment.note));
      const times = assessment.times || item.segment_plan.evidence
        .filter(frame => assessment.available.includes(frame.id)).map(frame => frame.at);
      if (times.length) evidence.append(node('p', 'muted',
        '抽样画面 · ' + [...times].sort((a, b) => a - b).map(detailedTime).join(' / ')));
      if (!highlight) evidence.append(node('p', 'muted', '抽样可能遗漏瞬间，仍可保留整段。'));
      detail.append(evidence);
    }
    if (detail.childElementCount > 1) meta.append(detail);
    if (analysis?.flags?.length) {
      const flag = analysis.flags[0];
      detail.append(node('p', 'muted', time(flag.at) + ' · ' + flag.label));
    }
    if (state.status === 'review' && analysis) {
      const label = node('label');
      const checkbox = node('input');
      checkbox.type = 'checkbox';
      checkbox.checked = decision !== 'discard';
      checkbox.onchange = () => update('choose', {id: item.id, selection: checkbox.checked ? 'keep' : 'discard'});
      label.append(checkbox, decision === 'review' ? ' 原位保留' : ' 保留原片');
      const decisions = node('div', 'video-decisions');
      meta.append(decisions);
      decisions.append(label);
      if (decision !== 'review') {
        decisions.append(button('标记待确认', () => update('choose', {id: item.id, selection: 'review'}), 'video-hold'));
      } else {
        decisions.append(button('确认保留', () => update('choose', {id: item.id, selection: 'keep'}), 'video-hold'));
      }
    }
    const location = state.locations?.[item.path];
    if (location) {
      const outcome = location.destination_exists
        ? (location.source_exists ? '两处均有文件，待核对' : '待删除视频 / ' + location.current.split(/[/\\]/).pop())
        : (location.source_exists ? '独立视频 / ' + item.name : '文件位置待核对');
      meta.append(node('p', 'video-location', outcome));
    }
    row.append(media, meta);
    return row;
  }

  function confirm(rejected) {
    const content = node('div');
    content.append(node('p', '', '将 ' + rejected.length + ' 段视频移入「待删除视频」。保留和待确认的文件留在原位。'));
    const actions = node('div', 'bar');
    actions.append(button('取消', () => dialog.close()), button('确认整理', () => {
      dialog.close();
      update('confirm', {discard_ids: rejected.map(item => item.id)});
    }, 'primary'));
    content.append(actions);
    openDialog('确认整理视频', content);
  }

  function draw() {
    stopPreview();
    main.replaceChildren();
    header.querySelector('nav')?.remove();
    header.append(links());
    if (state.status === 'unprepared') {
      if (saving) {
        title('正在生成视频预览', '仅处理独立视频。你可以先返回照片页。');
      } else {
        title('视频选片 · Beta', '生成预览需要时间和本机磁盘空间。高光可能漏选，请在整理前核对。你也可以跳过视频，直接整理照片。');
        if (message) main.append(node('p', 'notice error', message));
        const actions = node('div', 'bar');
        actions.append(button('返回照片页', () => location.assign(deskUrl())),
          button('生成本地预览', () => update('prepare'), 'primary'));
        main.append(actions);
      }
      return;
    }
    if (state.status === 'unavailable') {
      title('视频选片台', '这个工作区还没有可用的视频复核记录。');
      return;
    }
    header.querySelector('.header-sub').textContent = state.mixed
      ? '本地运行 · 照片与视频统一整理' : '本地运行 · 仅整理当前视频目录';
    const items = state.items;
    const rejected = items.filter(item => statusOf(item) === 'discard');
    const held = items.filter(item => statusOf(item) === 'review').length;
    const stats = node('div', 'stats');
    const organized = state.status === 'organized';
    const locked = state.status === 'locked';
    title(locked ? '查看视频' : organized ? '视频整理完成' : '筛选独立视频',
      locked ? '请返回照片页查看整理状态、继续调整或还原。' :
      state.mixed ? '点封面放大预览，点时间轴看原片。选择自动保存，最后回照片页统一确认整理。' :
      organized ? '查看文件的当前位置，或还原这次视频整理。' : '点封面放大预览，点时间轴看原片。');
    for (const [label, value] of [
      ['视频总数', items.length], ['已选保留', items.length - held - rejected.length],
      ['待确认 · 原位保留', held], [organized ? '已移入待删除' : '待删除', rejected.length],
      ['后续永久删除可释放', size(rejected.reduce((total, item) => total + item.size, 0))],
    ]) {
      const element = node('div', 'stat');
      element.append(node('b', '', value), node('span', '', label));
      stats.append(element);
    }
    main.append(stats);
    if (message || state.error) main.append(node('p', 'notice' + (state.error ? ' error' : ''), state.error || message));
    const controls = node('div', 'video-controls');
    const filters = node('div', 'bar');
    const choices = [['all', '全部'], ['review', '待确认'], ['discard', '待删除']];
    const advice = new Map(items.map(item => [item, retentionOf(item)?.mode]));
    const byAdvice = Object.entries(strategies).map(([key, name]) =>
      [key, name, items.filter(item => advice.get(item) === key).length]).filter(([, , count]) => count);
    const highlights = items.filter(item => !item.preview_unavailable && confirmedHighlight(item));
    // A discovery is about content. Preserve per-copy decisions in the full file list.
    const uniqueSuggestions = matches => {
      const seen = new Set();
      return items.filter(item => {
        if (!matches(item)) return false;
        if (item.discovery.feedback_override || item.discovery.trims) return true;
        if (seen.has(item.sha256)) return false;
        seen.add(item.sha256);
        return true;
      });
    };
    const everyday = uniqueSuggestions(item => discoveryOf(item)?.picks.length && !confirmedHighlight(item));
    const sound = uniqueSuggestions(item => discoveryOf(item)?.sound);
    if (everyday.length) choices.push(['everyday', '日常发现 · ' + everyday.length]);
    if (sound.length) choices.push(['sound', '声音亮点 · ' + sound.length]);
    if (highlights.length) choices.push(['highlight', '有高光 · ' + highlights.length]);
    const personalCount = highlights.filter(personalHighlight).length;
    if (personalCount && personalCount < highlights.length) choices.push(['personal', '人物与回忆']);
    if (!choices.some(([key]) => key === filter) && !byAdvice.some(([key]) => filter === 'retain-' + key)) filter = 'all';
    for (const [key, label] of choices) {
      filters.append(button(label, () => { filter = key; draw(); }, filter === key ? 'active' : ''));
    }
    const actions = node('div', 'bar');
    if (state.mixed) {
      if (locked) {
        actions.append(button('返回照片页', () => location.assign(deskUrl())));
      } else {
        if (items.some(item => item.preview_unavailable)) {
          actions.append(button('重新生成预览', () => update('prepare')));
        }
        actions.append(button('恢复视频推荐', () => update('reset')),
          button('完成复核，返回照片页', () => update('done'), 'primary'));
      }
    } else if (state.status === 'review') {
      const submit = button('确认整理', () => confirm(rejected), 'primary');
      submit.disabled = rejected.length === 0;
      actions.append(button('恢复推荐', () => update('reset')), submit);
    } else {
      if (!organized) actions.append(button('继续整理', () => update('resume')));
      actions.append(button('还原本次视频整理', () => update('restore'), 'primary'));
    }
    controls.append(filters, actions);
    main.append(controls);
    if (byAdvice.length) {
      const strategyBar = node('div', 'video-retention-filters');
      strategyBar.append(node('strong', '', '保留建议'));
      for (const [key, name, count] of byAdvice) {
        const active = filter === 'retain-' + key;
        const control = button(name + ' · ' + count, () => {
          filter = active ? 'all' : 'retain-' + key;
          draw();
        }, active ? 'active' : '');
        control.setAttribute('aria-pressed', String(active));
        strategyBar.append(control);
      }
      strategyBar.append(node('span', '', '保存精选会生成新文件，原片不变。'));
      main.append(strategyBar);
    }
    if (filter === 'everyday' || filter === 'sound') {
      main.append(node('p', 'video-discovery-hint', filter === 'everyday'
        ? '这里看没有标记高光的视频。同样的内容只展示一次，单独修订的副本除外。放大后点编号回放，按 C 批注。'
        : '本机找到了音量上升的位置。点封面放大后选择「声音亮点」，听听这几秒。'));
    }
    const byId = new Map(items.map(item => [item.id, item]));
    const used = new Set(state.groups.flatMap(group => group.ids));
    const groups = [...state.groups,
      {kind: 'other', ids: items.filter(item => !used.has(item.id)).map(item => item.id)}];
    let shown = 0;
    for (const group of groups) {
      const visible = group.ids.map(id => byId.get(id)).filter(item => {
        if (filter.startsWith('retain-')) return advice.get(item) === filter.slice(7);
        if (filter === 'everyday') return everyday.includes(item);
        if (filter === 'sound') return sound.includes(item);
        if (filter === 'highlight') return highlights.includes(item);
        if (filter === 'personal') return highlights.includes(item) && personalHighlight(item);
        return filter === 'all' || statusOf(item) === filter;
      });
      if (visible.length === 0) continue;
      const wrapper = node('section', 'group');
      const heading = node('div', 'grouphead');
      heading.append(node('h2', '', group.label || {exact: '完全重复', similar: '相同事件 · 可比较', other: '独立事件'}[group.kind]),
                     node('small', '', visible.length + ' 段'));
      wrapper.append(heading, ...visible.map(card));
      main.append(wrapper);
      shown += visible.length;
    }
    if (shown === 0) main.append(node('p', 'empty', '没有符合条件的视频。'));
  }

  const loadReview = () => stateRequest().then(result => {
    state = result;
    draw();
  }).catch(error => {
    main.replaceChildren(node('p', 'notice error', error.message));
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted) loadReview();
  });
  loadReview();
})();
