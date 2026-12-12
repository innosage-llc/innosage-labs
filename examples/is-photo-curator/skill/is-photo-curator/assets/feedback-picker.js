(() => {
  const stamp = seconds => {
    const ms = Math.round(seconds * 1000);
    const pad = n => String(n).padStart(2, '0');
    return pad(Math.floor(ms / 60000)) + ':' + pad(Math.floor(ms / 1000) % 60) + '.' +
      String(ms % 1000).padStart(3, '0');
  };

  window.mountFeedbackPicker = (container, {kind, src, duration, anchor = {}, readOnly = false}) => {
    function add(parent, tag, cls, text = '') {
      const el = document.createElement(tag);
      el.className = cls;
      el.textContent = text;
      parent.append(el);
      return el;
    }
    function button(parent, text, action) {
      const el = add(parent, 'button', '', text);
      el.type = 'button';
      el.onclick = action;
      return el;
    }
    const clip = kind === 'video';
    const selected = {...anchor};
    const root = add(container, 'div', 'fp-picker');
    const stage = add(root, 'div', 'fp-stage');
    const media = add(stage, clip ? 'video' : 'img', 'fp-media');
    const plane = add(stage, 'div', 'fp-plane');
    const pin = add(plane, 'i', 'fp-dot');
    const actions = add(root, 'div', 'fp-tools');
    const status = add(root, 'div', 'fp-tip');
    status.setAttribute('role', 'status');
    let pinning = !clip && !readOnly, replay, refresh = () => {};
    let locate, clearPin;
    function updatePin() {
      const marked = Number.isFinite(selected.x) && Number.isFinite(selected.y);
      pin.hidden = !marked || (clip && Math.abs(media.currentTime - selected.at) > .08);
      if (marked) {
        pin.style.left = selected.x * 100 + '%';
        pin.style.top = selected.y * 100 + '%';
      }
      plane.classList.toggle('fp-marking', pinning);
      if (clip) media.controls = !pinning;
      if (locate) {
        locate.setAttribute('aria-pressed', String(pinning));
        locate.textContent = pinning ? '取消定位' : '标记画面';
      }
      if (clearPin) clearPin.hidden = !marked;
      status.textContent = pinning ? '点按画面标记位置' + (clip && selected.end != null ? ' · 选区起点' : '') :
        marked ? (clip ? '画面标记位于 ' + stamp(selected.at) : '已标记画面位置') : '';
    }
    // Match the visible object-fit:contain rectangle. Letterbox bars are never selectable.
    const fit = () => {
      const w = media.videoWidth || media.naturalWidth, h = media.videoHeight || media.naturalHeight;
      if (!w || !h) return;
      const scale = Math.min(stage.clientWidth / w, stage.clientHeight / h);
      plane.style.width = w * scale + 'px';
      plane.style.height = h * scale + 'px';
    };
    const observer = new ResizeObserver(fit);
    observer.observe(stage);
    const forgetPin = () => { delete selected.x; delete selected.y; };
    if (!readOnly) {
      plane.onclick = event => {
        const rect = plane.getBoundingClientRect();
        const x = (event.clientX - rect.left) / rect.width;
        const y = (event.clientY - rect.top) / rect.height;
        if (!(pinning && x >= 0 && x <= 1 && y >= 0 && y <= 1)) return;
        Object.assign(selected, {x, y});
        if (clip) pinning = false;
        updatePin();
      };
      if (clip) locate = button(actions, '标记画面', () => {
        pinning = !pinning;
        if (pinning) {
          if (selected.end == null) select(media.currentTime);
          else seek(selected.at);
        }
        updatePin();
      });
      clearPin = button(actions, '移除标记', () => { forgetPin(); updatePin(); });
    }
    function seek(at, play = false) {
      cancelAnimationFrame(replay);
      media.pause();
      media.currentTime = at;
      if (!play) return;
      const stop = () => {
        if (media.currentTime >= selected.end) {
          media.pause();
          media.currentTime = selected.end;
        } else if (!media.paused && media.isConnected) replay = requestAnimationFrame(stop);
      };
      media.play().then(stop, () => { status.textContent = '请用播放器开始播放'; });
    }
    function select(at, end, moveEnd = false) {
      if (selected.at !== at) forgetPin();
      selected.at = Math.max(0, Math.min(at, duration - .001));
      if (end > selected.at) selected.end = Math.min(duration, end);
      else delete selected.end;
      seek(moveEnd && selected.end != null ? selected.end : selected.at);
      refresh();
    }
    function mark(which) {
      pinning = false;
      if (which === 'i') select(media.currentTime, selected.end);
      else if (which === 'o') {
        if (media.currentTime > (selected.at ?? 0)) select(selected.at ?? 0, media.currentTime, true);
        else status.textContent = '请先把播放位置移到起点之后';
      } else select(media.currentTime);
    }
    function hotkey(event) {
      if (!root.isConnected || event.repeat || event.isComposing || event.ctrlKey || event.altKey || event.metaKey ||
          event.target.closest?.('input,textarea,select,[contenteditable]')) return;
      const key = event.key.toLowerCase();
      if (key === 'i' || key === 'o') {
        event.preventDefault();
        mark(key);
      }
    }
    if (clip) {
      media.playsInline = true;
      media.preload = 'metadata';
      media.setAttribute('aria-label', '视频反馈预览');
      const line = add(root, 'div', 'fp-line');
      const current = add(line, 'span', 'fp-clock');
      const range = add(line, 'strong', 'fp-range');
      const track = add(root, 'div', 'fp-track');
      const zone = add(track, 'div', 'fp-zone');
      const head = add(track, 'span', 'fp-head');
      const start = add(track, 'i', 'fp-start');
      const finish = add(track, 'i', 'fp-end');
      const controls = add(root, 'div', 'fp-tools');
      const limit = add(root, 'div', 'fp-tip');
      const percent = t => t * 100 / duration + '%';
      if (!readOnly) {
        track.classList.add('fp-editable');
        button(controls, '标此刻', () => mark('point'));
        button(controls, 'I 起点', () => mark('i'));
        button(controls, 'O 终点', () => mark('o'));
        button(controls, '整段', () => {
          delete selected.at; delete selected.end;
          forgetPin(); pinning = false; seek(media.currentTime); refresh();
        });
        let drag;
        const timeAt = event => {
          const rect = track.getBoundingClientRect();
          return Math.max(0, Math.min(duration, Math.round((event.clientX - rect.left) * duration * 1000 / rect.width) / 1000));
        };
        track.onpointerdown = e => {
          if (!e.isPrimary || e.button !== 0) return;
          pinning = false;
          track.setPointerCapture(e.pointerId);
          drag = {x: e.clientX, at: timeAt(e), target: e.target};
          if (e.target !== start && e.target !== finish) select(drag.at);
        };
        track.onpointermove = e => {
          if (!drag || !track.hasPointerCapture(e.pointerId)) return;
          const t = timeAt(e);
          if (drag.target === start) select(Math.min(t, (selected.end ?? duration) - .001), selected.end);
          else if (drag.target === finish) select(selected.at, Math.max(selected.at + .001, t), true);
          else if (Math.abs(e.clientX - drag.x) > 2) select(Math.min(t, drag.at), Math.max(t, drag.at), t > drag.at);
        };
        track.onlostpointercapture = () => { drag = null; };
        document.addEventListener('keydown', hotkey);
        add(root, 'div', 'fp-tip', '点按时间轴选时刻，拖动选区间。可拖两端微调。');
      }
      const play = button(controls, '', () => {
        pinning = false;
        refresh();
        seek(selected.at, selected.end != null);
      });
      const tick = () => {
        current.textContent = stamp(media.currentTime) + ' / ' + stamp(duration);
        head.style.left = percent(media.currentTime);
        if (selected.x != null) pin.hidden = Math.abs(media.currentTime - selected.at) > .08;
      };
      media.ontimeupdate = media.onseeked = tick;
      media.onloadedmetadata = () => {
        fit();
        if (selected.at != null) media.currentTime = selected.at;
      };
      refresh = () => {
        const {at, end} = selected;
        limit.textContent = end - at > 30 ? '如需补看画面，请将选区缩短到 30 秒以内。' : '';
        start.hidden = play.hidden = at == null;
        finish.hidden = zone.hidden = end == null;
        play.textContent = end != null ? '▶ 回放选区' : '回到标记';
        range.textContent = at == null ? '整段视频' : stamp(at) + (end != null ? ' – ' + stamp(end) : '');
        if (at != null) start.style.left = zone.style.left = percent(at);
        if (end != null) {
          finish.style.left = percent(end);
          zone.style.width = percent(end - at);
        }
        updatePin();
        tick();
      };
      refresh();
    } else {
      media.alt = '照片反馈预览';
      media.onload = fit;
      updatePin();
    }
    media.onerror = () => { status.textContent = '预览暂时不可用'; };
    media.src = src;
    return {
      getAnchor: () => ({...selected}),
      destroy() {
        observer.disconnect();
        document.removeEventListener('keydown', hotkey);
        cancelAnimationFrame(replay);
        if (clip) { media.pause(); media.removeAttribute('src'); media.load(); }
        root.remove();
      },
    };
  };
})();
