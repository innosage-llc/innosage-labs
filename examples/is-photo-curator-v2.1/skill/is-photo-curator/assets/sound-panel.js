// Pure device state and prompt decisions shared by the header and dialog.
window.soundPanel = (() => {
  'use strict';
  const active = phase => ['installing', 'verifying'].includes(phase);
  const busy = a => active(a.speech_status) || active(a.ambient_status);
  function label(a) {
    const phases = [a.speech_status, a.ambient_status];
    if (phases.includes('installing')) return '安装中';
    if (phases.includes('verifying')) return '验证中';
    if (phases.includes('failed') || !a.media_ready) return '需要修复';
    if (phases.includes('unverified')) return '尚未验证';
    if (a.ready) return '已就绪';
    return a.speech_ready || a.ambient_ready ? '部分就绪' : '';
  }
  function plan(a) {
    const status = label(a);
    const qwen = a.preferred === 'Qwen3-ASR';
    const size = qwen ? '约 6.5 GB' : '约 148 MB';
    const stack = qwen ? 'Qwen3-ASR 1.7B 和 0.6B 时间对齐模型（MLX）' : '多语种 Whisper base（whisper.cpp）';
    const missing = [];
    if (!a.speech_ready) missing.push('对白识别');
    if (!a.ambient_ready) missing.push('环境声识别');
    if (!a.media_ready) missing.push(a.missing_media);
    const scope = missing.join('、');
    const prompt = part => {
      const target = part || scope;
      const request = busy(a) || !target || (status === '尚未验证' && !part) ? '只报告当前状态，不要启动安装。' :
        '如果安装正在进行，请报告进度并等待，不要重复启动。否则只安装或修复缺失的' + target + '。' +
        (target.includes('对白') ? '对白优先使用' + stack + '，识别英语和普通话。' : '') +
        (target.includes('环境声') ? '环境声使用 YAMNet。' : '');
      return '请使用 is-photo-curator v2 检查' + (a.device === '本机' ? '本机' : '这台 ' + a.device + ' ') + '的声音能力。' + request +
        '保留可用组件，核验结果并报告。不要扫描素材、上传录音、启动分析或更改文件夹设置。';
    };
    const verb = status === '需要修复' ? '修复' : status === '尚未验证' ? '检查' :
      status === '部分就绪' ? '补装' : '安装';
    const name = missing.length === 1 ? (!a.speech_ready ? '对白' : !a.ambient_ready ? '环境声' : '媒体工具') : '';
    const available = a.speech_ready ? '对白识别已可用' : a.ambient_ready ? '环境声已可用' : '';
    const cost = !a.speech_ready ? '英语和普通话模型' + size + '，另需运行环境' : '可选装环境声识别';
    let hint = [available || '本机选装', cost].join(' · ');
    if (busy(a)) hint = '可以先关闭窗口，返回后会自动检查。';
    else if (status === '需要修复') hint = [!a.media_ready ? '缺少 ' + a.missing_media :
      (a.speech_status === 'failed' ? '对白识别' : '环境声识别') + '安装或验证失败', available].filter(Boolean).join(' · ');
    else if (status === '尚未验证') hint = '尚未确认安装结果。若正在下载，请等待完成。';
    return {status, size, stack, prompt, verb, hint, copyLabel:'复制' + name + verb + '指令给 Codex'};
  }

  function example(el, btn, url) {
    // Normalized peaks of three synthetic phrases. Only the highlighted phrase is played.
    const peaks = [3,63,85,85,79,64,15,25,50,73,72,71,69,35,57,62,58,50,24,40,36,46,64,62,56,45,22,22,28,46,88,91,90,73,57,
      22,22,52,78,72,58,39,28,33,62,62,48,43,32,31,86,89,81,73,78,72,44,47,64,68,61,52,
      37,48,72,80,79,65,55,51,13,0,0,0,0,14,26,30,25,100,100,92,79,65,46,70,78,78,76,64,15,43,39,50,65,64,63,57,47,26,70,70,66,52];
    const figure = el('figure', 'wb-sound-demo');
    const caption = el('figcaption');
    const canvas = el('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    const sample = el('audio');
    sample.preload = 'none';
    sample.src = url;
    const listen = btn('试听「生日快乐」', 'wb-btn wb-btn-sm', async () => {
      if (!sample.paused) return sample.pause();
      sample.currentTime = 0;
      try { await sample.play(); }
      catch { listen.textContent = '重试试听'; }
    });
    caption.append('对白搜索示例 · 合成语音', listen);
    const transcript = el('div');
    transcript.append('大家一起说，', el('mark', '', '生日快乐！'), ' 来，吹蜡烛吧。');
    figure.append(caption, canvas, transcript, sample);
    const ctx = canvas.getContext('2d');
    let frame;
    function draw() {
      const w = canvas.width = canvas.clientWidth * 2;
      const h = canvas.height = 136;
      const step = w / peaks.length;
      peaks.forEach((v,i) => {
        const height = Math.max(6, v * 1.15);
        ctx.fillStyle = i >= 35 && i < 62 ? '#b95b12' : '#75a989';
        ctx.fillRect(i * step, (h-height)/2, step*.6, height);
      });
      if (!sample.paused && sample.duration) {
        ctx.fillStyle = '#143b26';
        ctx.fillRect(step * (35 + 27 * sample.currentTime / sample.duration), 4, 4, h - 8);
      }
    }
    function tick() { draw(); if (!sample.paused) frame = requestAnimationFrame(tick); }
    sample.onplay = () => {
      listen.textContent = '停止试听';
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches) tick();
    };
    sample.onpause = () => {
      cancelAnimationFrame(frame);
      listen.textContent = '试听「生日快乐」';
      draw();
    };
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    return {figure, stop:() => sample.pause(), dispose:() => { observer.disconnect(); sample.pause(); cancelAnimationFrame(frame); }};
  }
  function evidence(s) {
    const status = {no_audio:'无音轨', no_speech:'未识别到对白', silent:'近乎静音',
      failed:'转录失败', unavailable:'对白未配置', skipped:'已跳过对白', ready:'未识别到对白'};
    const speech = s.speech ? (s.imported ? '字幕 ' : '对白 ') + s.speech + ' 句' :
      status[s.speech_status] || '对白未分析';
    const ambient = s.ambient ? '环境声 ' + s.ambient + ' 条' :
      s.ambient_status === 'failed' ? '环境声分析失败' : s.ambient_status === 'ready' ? '未检出环境声标签' : '';
    const review = {pending:'声音待 AI 复核', reviewed:'AI 已复核，未引用', cited:'AI 已引用声音'};
    return [speech, ambient, review[s.review]].filter(Boolean).join(' · ');
  }
  return {label, plan, busy, example, evidence};
})();
