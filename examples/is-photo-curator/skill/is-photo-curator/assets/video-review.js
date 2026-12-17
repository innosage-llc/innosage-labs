(() => {
  const videoMode = new URLSearchParams(location.search).get('video') === '1';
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
    for (const [label, href, active] of [['照片', base, !videoMode], ['视频 Beta', base + '?video=1', videoMode], ['精选素材库',base+'?library=1',false]]) {
      const link = node('a', '', label);
      link.href = href;
      link.addEventListener('click', event => {
        if (videoMode && saving) event.preventDefault();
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
  if (!videoMode) {
    stateRequest().then(result => {
      if (!result.mixed && result.status !== 'unavailable') header.append(links());
    }).catch(() => {});
    window.addEventListener('pageshow', event => {
      if (event.persisted) refresh(true);
    });
    return;
  }

  let state;
  let filter = 'all';
  let saving = false;
  let message = '';
  const defaultPreviewRate = 4;
  let mutePreference = false;
  const playbackSegments = new WeakMap();
  let activePreview;
  let hoverSkim;
  let returnFromDialog;
  const dialog = node('dialog', 'video-dialog');
  document.body.append(dialog);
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

  async function update(action, value = {}) {
    if (saving) return;
    if (action === 'prepare') {
      stopPreview();
      return beginVideo(state.revision, false);
    }
    saving = true;
    message = '';
    try {
      const response = await fetch(base + 'video/' + action, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({...value, revision: state.revision}),
      });
      const result = await response.json();
      if (!response.ok) {
        state = await stateRequest();
        throw new Error(result.error || '操作失败');
      }
      state = result;
      if (action === 'done') {
        location.assign(base);
        return;
      }
      if (action === 'confirm' && result.excerpts?.length) {
        message = `已另存 ${result.excerpts.length} 份 MP4 到「精选片段」。`;
      }
      if (action === 'restore' && result.status === 'review') message = '已还原，视频已回到「独立视频」。';
    } catch (error) {
      message = error.message;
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
    const {video, panel, preview, poster, timeline} = activePreview;
    activePreview = null;
    timeline.selectSegment(null);
    video.pause();
    video.removeAttribute('src');
    video.load();
    panel.remove();
    preview.icon.textContent = '▶ 播放';
    preview.screen.replaceChildren(poster, preview.icon);
    preview.screen.setAttribute('aria-label', '4× 播放预览 ' + preview.name);
  }

  function openDialog(titleText, content, release) {
    if (!release) stopPreview();
    returnFromDialog = release;
    dialog.replaceChildren();
    const heading = node('header');
    heading.append(node('strong', '', titleText), button('关闭', () => dialog.close()));
    dialog.append(heading, content);
    dialog.showModal();
  }

  function createPlayer(item, {at = 0, rate = 1, muted = false, segment} = {}) {
    const video = node('video');
    video.controls = true;
    video.playsInline = true;
    video.preload = 'metadata';
    video.muted = muted;
    video.defaultPlaybackRate = rate;
    video.playbackRate = rate;
    if (segment) playbackSegments.set(video, segment);
    const start = () => {
      if (video.isConnected) video.play().catch(() => {});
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
    const stopAtEnd = () => {
      const limit = playbackSegments.get(video);
      if (!limit || video.currentTime < limit.end) return;
      video.pause();
      if (video.currentTime > limit.end + .02) video.currentTime = limit.end;
    };
    const checkFrame = () => {
      pendingFrame = undefined;
      stopAtEnd();
      if (!video.paused && playbackSegments.has(video)) pendingFrame = video.requestVideoFrameCallback(checkFrame);
    };
    video.addEventListener('timeupdate', stopAtEnd);
    video.addEventListener('play', () => {
      const limit = playbackSegments.get(video);
      if (!limit) return;
      if (video.currentTime < limit.at - .02 || video.currentTime >= limit.end - .02) video.currentTime = limit.at;
      if (video.requestVideoFrameCallback && pendingFrame === undefined) {
        pendingFrame = video.requestVideoFrameCallback(checkFrame);
      }
    });
    video.addEventListener('pause', () => {
      if (pendingFrame !== undefined) video.cancelVideoFrameCallback(pendingFrame);
      pendingFrame = undefined;
    });
    const frames=item.analysis.frames || [];
    if(frames.length)video.poster=asset(item,frames.reduce((a,b)=>Math.abs(b.at-at)<Math.abs(a.at-at)?b:a).file);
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

  function showPreview(item, preview, timeline, options = {}) {
    stopPreview();
    const panel = node('div', 'video-play-controls');
    const currentRate = options.rate ?? defaultPreviewRate;
    const video = createPlayer(item, {...options, rate: currentRate, muted: !item.analysis.has_audio || mutePreference});
    video.controls = false;
    video.addEventListener('loadedmetadata', () => fitPreview(preview, video.videoWidth, video.videoHeight), {once: true});
    const poster = preview.screen.firstElementChild;
    const syncToggle = () => {
      if (activePreview?.video !== video) return;
      preview.icon.textContent = video.paused ? '▶ 播放' : '⏸ 暂停';
      preview.screen.setAttribute('aria-label', (video.paused ? '播放预览 ' : '暂停预览 ') + item.name);
    };
    for (const event of ['play', 'pause', 'ended']) video.addEventListener(event, syncToggle);
    const error = node('span', 'video-preview-error');
    error.setAttribute('role', 'status');
    video.addEventListener('error', () => {
      if (video.isConnected && video.getAttribute('src')) error.textContent = '播放失败';
    });
    panel.append(error);
    timeline.updatePosition(options.at || 0);
    timeline.selectSegment(options.segment);
    video.addEventListener('reviewsegmentchange', () => timeline.selectSegment(playbackSegments.get(video)));
    video.addEventListener('timeupdate', () => {
      if (activePreview?.video === video && !timeline.dragging && !video.seeking) {
        timeline.updatePosition(video.currentTime);
      }
    });
    preview.screen.replaceChildren(video, preview.icon);
    preview.canvas.append(panel);
    activePreview = {video, panel, preview, poster, timeline, hasAudio: item.analysis.has_audio};
  }

  function seekPreview(item, preview, timeline, at, resume) {
    timeline.updatePosition(at);
    if (activePreview?.preview === preview && activePreview.video.readyState >= 1) {
      const {video} = activePreview;
      const segment = playbackSegments.get(video);
      if (!segment || dialog.open) {
        if (segment && (at < segment.at || at >= segment.end)) {
          playbackSegments.delete(video);
          video.dispatchEvent(new Event('reviewsegmentchange'));
        }
        video.currentTime = Math.max(0, Math.min(at, video.duration - .02));
        if (resume && video.paused) video.play().catch(() => {});
        return;
      }
    }
    showPreview(item, preview, timeline, {at, rate: 2});
  }

  function playSegment(item, preview, timeline, segment) {
    // Start in the expanded player. Its own markers switch intervals in place.
    if (!dialog.open) {
      showPreview(item, preview, timeline, {at: segment.at, rate: 1, segment});
      expandPreview();
      return;
    }
    const {video} = activePreview;
    video.pause();
    playbackSegments.set(video, segment);
    video.defaultPlaybackRate = 1;
    video.playbackRate = 1;
    timeline.updatePosition(segment.at);
    video.dispatchEvent(new Event('reviewsegmentchange'));
    if (video.readyState >= 1) {
      video.currentTime = segment.at;
      video.play().catch(() => {});
    }
  }

  function expandPreview() {
    const {video, preview, timeline} = activePreview;
    const placeholder = document.createComment('video timeline');
    timeline.before(placeholder);
    const content = node('div', 'video-expanded');
    const controls = node('div', 'video-segment-controls');
    const toggle = button('播放', () => {
      if (video.paused) video.play().catch(() => {});
      else video.pause();
    });
    const mute = button('静音', () => { mutePreference = video.muted = !video.muted; });
    mute.disabled = !activePreview.hasAudio;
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
    const full = button('切到全片', () => {
      playbackSegments.delete(video);
      video.dispatchEvent(new Event('reviewsegmentchange'));
      video.play().catch(() => {});
    });
    const replay = button('重播片段', () => {
      const segment = playbackSegments.get(video);
      if (!segment || video.readyState < 1) return;
      video.currentTime = segment.at;
      timeline.updatePosition(segment.at);
      video.play().catch(() => {});
    });
    const phases = node('div', 'video-phase-actions');
    phases.setAttribute('role', 'group');
    phases.setAttribute('aria-label', '高光关键画面');
    let previousSegment;
    const sync = () => {
      const segment = playbackSegments.get(video);
      toggle.textContent = video.paused ? '播放' : '暂停';
      mute.textContent = mute.disabled ? '没有音轨' : video.muted ? '取消静音' : '静音';
      speed.value = video.playbackRate;
      full.hidden = replay.hidden = !segment;
      if (segment !== previousSegment) {
        previousSegment = segment;
        phases.replaceChildren();
        for (const frame of segment?.phases || []) {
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
    controls.append(toggle, speed, mute, full, replay);
    content.append(video, timeline, controls, phases);
    sync();
    openDialog(preview.name, content, () => {
      for (const name of events) video.removeEventListener(name, sync);
      placeholder.replaceWith(timeline);
      if (activePreview?.video === video) stopPreview();
      else video.pause();
    });
    // A new player seeks before playing in loadedmetadata. Resume a ready
    // inline player from this same user gesture, including a paused thumbnail.
    if (video.readyState >= 1 && video.paused) video.play().catch(() => {});
  }

  function previewCover(frames, segment) {
    if (segment?.poster) return segment.poster;
    const middle = frames[Math.floor(frames.length / 2)];
    if (!segment) return middle.file;
    const center = (segment.at + segment.end) / 2;
    return frames.reduce((closest, frame) =>
      Math.abs(frame.at - center) < Math.abs(closest.at - center) ? frame : closest, middle).file;
  }

  function makePreview(item, cover, timeline, setOrientation) {
    const element = node('div', 'video-preview');
    const canvas = node('div', 'video-preview-canvas');
    const screen = button('', () => {
      if (activePreview?.preview !== preview) return showPreview(item, preview, timeline);
      const {video} = activePreview;
      if (video.paused) video.play().catch(() => {});
      else video.pause();
    }, 'video-preview-screen');
    const icon = node('span', 'video-preview-play', '▶ 播放');
    icon.setAttribute('aria-hidden', 'true');
    const preview = {element, screen, canvas, icon, name: item.name, setOrientation};
    screen.setAttribute('aria-label', '4× 播放预览 ' + item.name);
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
    const expand = button('⤢ 放大', () => {
      if (activePreview?.preview !== preview) showPreview(item, preview, timeline);
      expandPreview();
    }, 'video-expand');
    expand.setAttribute('aria-label', '放大播放 ' + item.name);
    canvas.append(screen, expand);
    element.append(canvas);
    return preview;
  }

  function addMedia(item, media, setOrientation) {
    const {frames, duration} = item.analysis;
    const regularFrames = frames.filter(frame => !frame.label);
    const stripFrames = regularFrames.length ? regularFrames : frames;
    const sample = representative(item);
    const highlight = confirmedHighlight(item);
    const timeline = node('div', 'video-timeline');
    const cover = previewCover(stripFrames, sample);
    const preview = makePreview(item, cover, timeline, setOrientation);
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
    const picks = node('div', 'video-segments');
    picks.setAttribute('role', 'group');
    picks.setAttribute('aria-label', '原速播放片段');
    const markers = new Map();
    for (const [segment, kind, name] of [
      [sample, 'is-representative', '代表片段'],
      [highlight, 'is-highlight', '高光时刻'],
    ]) {
      if (!segment) continue;
      const range = node('span', 'video-highlight-range ' + kind);
      range.style.left = segment.at / duration * 100 + '%';
      range.style.width = (segment.end - segment.at) / duration * 100 + '%';
      track.append(range);
      const stamp = detailedTime(segment.at) + '–' + detailedTime(segment.end);
      const basis = {local: '本地选取', visual: '画面复核', fallback: '兜底预览'}[segment.source];
      const evidence = [basis, segment.label].filter(Boolean).join(' · ');
      const category = segment === highlight && highlightKinds.get(segment.kind);
      const heading = category ? name + ' · ' + category : name;
      const reason = segment === highlight && segment.reason !== segment.label && segment.reason;
      const marker = button('', () => playSegment(item, preview, timeline, segment), 'video-highlight-marker ' + kind);
      marker.dataset.at = segment.at;
      marker.dataset.end = segment.end;
      marker.append(node('strong', '', '▶ ' + heading), node('time', '', stamp), node('span', '', evidence));
      if (reason) marker.append(node('span', 'video-highlight-reason', reason));
      marker.title = ['播放' + heading, stamp, evidence, reason].filter(Boolean).join(' · ');
      marker.setAttribute('aria-label', marker.title);
      picks.append(marker);
      markers.set(segment, marker);
    }
    timeline.selectSegment = current => {
      for (const [segment, marker] of markers) marker.setAttribute('aria-current', String(segment === current));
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
    if (markers.size) timeline.append(picks);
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
    const analysis = item.preview_unavailable ? null : item.analysis;
    const dimensions = node('span', 'video-dimensions');
    const describeOrientation = portrait => {
      const [large, small] = [analysis.width, analysis.height].sort((a, b) => b - a);
      dimensions.textContent = portrait ? small + ' × ' + large : large + ' × ' + small;
    };
    if (analysis) {
      describeOrientation(analysis.width < analysis.height);
      addMedia(item, media, describeOrientation);
    } else {
      media.append(node('p', 'muted', '此文件暂无可播放预览'));
    }
    const event = item.visual_review?.event;
    if (event) meta.append(node('h3', 'video-event', event));
    meta.append(node('div', 'filename', item.name),
      node('time','video-identity',item.recorded_at ? item.recorded_source+' '+item.recorded_at : '拍摄时间未知'));
    const description = node('p', 'muted', analysis ? time(analysis.duration) + ' · ' + size(item.size) + ' · ' : size(item.size || 0));
    if (analysis) description.append(dimensions);
    meta.append(description);
    const badge = decision === 'discard' ? ['discard', '建议删'] : decision === 'keep' ? ['', '建议保留'] : ['warn', '待确认'];
    if(item.comparison){
      meta.append(node('span','badge discard',decision==='discard'?'已选待删除 · 同场景重复':'AI 建议删 · 同场景重复'),
        node('p','',item.comparison.reason),node('small','muted','对比保留片 · '+item.comparison.name));
    } else {
      const status=item.selection?({keep:'已选保留', review:'待确认', discard:'已选待删除'})[decision]:badge[1];
      const count=item.discovery?.picks?.length;
      const use=decision!=='keep'?'':item.library_use?' · 整段可用':count?' · 局部精彩':'';
      meta.append(node('span', 'badge ' + badge[0], status+use));
    }
    if (item.preview_unavailable) {
      meta.append(node('p', '', '预览已失效，暂缓移动。请重新生成预览后复核。'));
    } else if (item.comparison) {
      if(decision!=='discard')meta.append(node('p','muted',decision==='review'?'当前待确认，原片留在原位':'当前保留原片，取消勾选才会移入待删除。'));
    } else if (item.selection && decision !== (item.visual_review?.recommendation || item.recommendation)) {
      meta.append(node('p', 'muted', '已覆盖原建议 · ' + explain(item)));
    } else {
      meta.append(node('p', '', (item.library_use && item.overview?.summary) || explain(item)));
    }
    const assessment = item.segments?.assessment;
    if (analysis && assessment && item.segment_plan && item.segments.review_key === item.segment_plan.key) {
      const highlight = confirmedHighlight(item);
      const detail = node('details', 'video-evidence');
      detail.append(node('summary', '', highlight ? '看高光依据' : '为什么没标高光？'));
      if (highlight) {
        for (const phase of highlight.phases) {
          detail.append(node('p', '', detailedTime(phase.at) + ' · ' + phase.label));
        }
      } else {
        const fallback = assessment.outcome === 'no_candidate' ? '没有找到可连续比较的片段。'
          : assessment.outcome === 'insufficient_context' ? '缺少同一时刻的前后对照。' : '现有画面不足以确认独特变化。';
        detail.append(node('p', '', assessment.note || fallback));
      }
      if (highlight && assessment.note) detail.append(node('p', '', assessment.note));
      const times = assessment.times || item.segment_plan.evidence
        .filter(frame => assessment.available.includes(frame.id)).map(frame => frame.at);
      if (times.length) detail.append(node('p', 'muted',
        '抽样画面 · ' + [...times].sort((a, b) => a - b).map(detailedTime).join(' / ')));
      if (!highlight && !item.library_use) detail.append(node('p', 'muted', '抽样可能遗漏瞬间，仍可保留整段。'));
      meta.append(detail);
    }
    if (analysis?.flags?.length) {
      const flag = analysis.flags[0];
      meta.append(node('p', 'muted', time(flag.at) + ' · ' + flag.label));
    }
    if (state.status === 'review' && analysis) {
      const label = node('label');
      const checkbox = node('input');
      checkbox.type = 'checkbox';
      checkbox.checked = decision !== 'discard';
      checkbox.onchange = () => update('choose', {id: item.id, selection: checkbox.checked ? 'keep' : 'discard'});
      label.append(checkbox, decision === 'review' ? ' 原位保留' : ' 保留');
      meta.append(label);
      if (decision !== 'review') {
        meta.append(button('标记待确认', () => update('choose', {id: item.id, selection: 'review'}), 'video-hold'));
      } else {
        meta.append(button('确认保留', () => update('choose', {id: item.id, selection: 'keep'}), 'video-hold'));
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

  function confirm(rejected, excerptIds) {
    const content = node('div');
    if (excerptIds.length) {
      content.append(node('p', 'notice',
        `先将 ${excerptIds.length} 份 MP4 另存到「精选片段」。保存失败时不移动原片。还原整理会保留这些副本。`));
    }
    content.append(node('p', '', '将 ' + rejected.length + ' 段视频移入「待删除视频」。保留和待确认的文件留在原位。'));
    const actions = node('div', 'bar');
    actions.append(button('取消', () => dialog.close()), button('确认整理', () => {
      dialog.close();
      update('confirm', {discard_ids: rejected.map(item => item.id), excerpt_ids: excerptIds});
    }, 'primary'));
    content.append(actions);
    openDialog('确认整理视频', content);
  }

  function draw() {
    stopPreview();
    main.replaceChildren();
    header.querySelector('nav')?.remove();
    header.append(links());
    const prep = state.preparation;
    if (prep?.active) return showVideoPreparation(prep);
    if (prep?.notice && !message) message=prep.notice;
    if (state.status === 'unprepared') {
      title('视频选片 · Beta', '生成预览需要时间和本机磁盘空间。高光可能漏选，请在整理前核对。你也可以跳过视频，直接整理照片。');
      if (prep?.error) main.append(node('p', 'notice error', prep.error));
      else if (message) main.append(node('p', 'notice', message));
      const actions = node('div', 'bar');
      actions.append(button('返回照片页', () => location.assign(base)),
        button(prep?.error ? '重试' : '生成本地预览', () => update('prepare'), 'primary'));
      main.append(actions);
      return;
    }
    if (state.status === 'unavailable') {
      title('视频选片台', '这个工作区还没有可用的视频复核记录。');
      return;
    }
    header.querySelector('strong').textContent = 'Photo Curator 选片台';
    header.querySelector('.header-sub').textContent = state.mixed
      ? '本地运行 · 照片与视频统一整理' : '本地运行 · 仅整理当前视频目录';
    document.title = 'Photo Curator · 视频选片台';
    const items = state.items;
    const rejected = items.filter(item => statusOf(item) === 'discard');
    const held = items.filter(item => statusOf(item) === 'review').length;
    const stats = node('div', 'stats');
    const organized = state.status === 'organized';
    const locked = state.status === 'locked';
    title(locked ? '查看视频' : organized ? '视频整理完成' : '筛选独立视频',
      locked ? '请返回照片页查看整理状态、继续调整或还原。' :
      state.mixed ? '悬停封面静音速览，点击代表片段或高光，自动放大并原速播放。选择自动保存，最后回照片页统一确认整理。' :
      organized ? '查看文件的当前位置，或还原这次视频整理。' : '点关键帧跳播。放大后可用时间轴查看片段、调速和开关声音。');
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
    const excerptIds = state.mixed ? [] : items.filter(item => item.save_excerpts).map(item => item.id);
    if (state.status === 'review' && excerptIds.length) {
      const note = node('div', 'mixed-review');
      const link = node('a', '', '查看或调整精选 →');
      link.href = base + '?next=1&video=1';
      note.append(node('strong', '', `确认整理时另存 ${excerptIds.length} 份精选到「精选片段」`), link);
      main.append(note);
    }
    if (prep?.error) {
      const retry=node('div','notice error',prep.error);
      retry.append(button('重试',()=>update('prepare')));
      main.append(retry);
    }
    if (message || state.error) main.append(node('p', 'notice' + (state.error ? ' error' : ''), state.error || message));
    const controls = node('div', 'video-controls');
    const filters = node('div', 'bar');
    const choices = [['all', '全部'], ['review', '待确认'], ['discard', '待删除']];
    const highlights = items.filter(item => !item.preview_unavailable && confirmedHighlight(item));
    if (highlights.length) choices.push(['highlight', '有高光 · ' + highlights.length]);
    const personalCount = highlights.filter(personalHighlight).length;
    if (personalCount && personalCount < highlights.length) choices.push(['personal', '人物与回忆']);
    if (!choices.some(([key]) => key === filter)) filter = 'all';
    for (const [key, label] of choices) {
      filters.append(button(label, () => { filter = key; draw(); }, filter === key ? 'active' : ''));
    }
    const actions = node('div', 'bar');
    if (state.mixed) {
      if (locked) {
        actions.append(button('返回照片页', () => location.assign(base)));
      } else {
        const failed = items.filter(item => !item.analysis || item.preview_unavailable).length;
        if (failed) {
          main.append(node('p', 'notice error', `${failed} 段视频暂无可用预览，原片留在原位。请核对文件后重新生成预览。`));
          actions.append(button('重新生成预览', () => update('prepare')));
        }
        actions.append(button('恢复视频推荐', () => update('reset')),
          button('完成复核，返回照片页', () => update('done'), 'primary'));
      }
    } else if (state.status === 'review') {
      const submit = button('确认整理', () => confirm(rejected, excerptIds), 'primary');
      submit.disabled = rejected.length === 0 && excerptIds.length === 0;
      actions.append(button('恢复推荐', () => update('reset')), submit);
    } else {
      if (!organized) actions.append(button('继续整理', () => update('resume')));
      actions.append(button('还原本次视频整理', () => update('restore'), 'primary'));
    }
    controls.append(filters, actions);
    main.append(controls);
    const byId = new Map(items.map(item => [item.id, item]));
    const used = new Set(state.groups.flatMap(group => group.ids));
    const groups = [...state.groups,
      {kind: 'other', ids: items.filter(item => !used.has(item.id)).map(item => item.id)}];
    let shown = 0;
    for (const group of groups) {
      const visible = group.ids.map(id => byId.get(id)).filter(item => {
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
