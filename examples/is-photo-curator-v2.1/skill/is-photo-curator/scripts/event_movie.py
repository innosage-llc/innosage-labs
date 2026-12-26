"""Render an owner-requested local event into a disposable, downloadable movie."""
from contextlib import contextmanager, suppress
import os
import math
import subprocess
import sys
import tempfile
import threading
import time
import secrets

import highlights
import movie_styles
import movie_assist
import movie_brief
from movie_styles import FPS, STYLES
import journal
from platform_io import Path, is_link
import video_export as media

_LOCK = threading.Lock()


def _still(source, image):
    # Decode the verified original, never a potentially stale card thumbnail.
    if sys.platform == 'darwin':
        from workflow import build_helper

        decoder = build_helper('preview', 'preview.swift')
        media._run([os.fspath(decoder), os.fspath(source), os.fspath(image)], 60)
        return
    if sys.platform == 'win32':
        from portable_images import image_tools
        Image, _, ImageOps = image_tools()
    else:
        from PIL import Image, ImageOps
    with Image.open(source) as raw:
        from portable_images import to_srgb
        photo = to_srgb(ImageOps.exif_transpose(raw).convert('RGB'),raw.info.get('icc_profile'))
        photo.thumbnail((1920,1920), Image.Resampling.LANCZOS)
        photo.save(image,'JPEG',quality=95)


def _piece(shot, dest, style, title, total, previous=None):
    """One encode per shot. Keep the full frame, including portrait inputs."""
    n = shot['frames']
    seconds = n/FPS
    offset = shot['offset']/FPS
    args = ['ffmpeg','-v','error','-nostdin','-n','-xerror','-threads','2','-filter_complex_threads','2']
    graph = []
    inputs = 0

    def add(*params):
        nonlocal inputs
        args.extend(params)
        inputs += 1
        return inputs-1

    def still(tile, suffix):
        image = dest.with_suffix(suffix)
        _still(Path(tile['_path']),image)
        return add('-protocol_whitelist','file','-f','image2','-pattern_type','none',
                   '-framerate','30','-i',os.fspath(image))

    def frame(index, name, conversion=''):
        # Scale once before splitting. Blurred side fill doesn't crop the foreground.
        graph.append(f'[{index}:V:0]{conversion}scale=1920:1080:force_original_aspect_ratio=decrease:'
                     'force_divisible_by=2:out_color_matrix=bt709:out_range=tv,setsar=1,'
                     f'format=yuv420p,split[{name}fg][{name}bg]')
        graph.append(f'[{name}bg]scale=240:134:force_original_aspect_ratio=increase,'
                     f'crop=240:134,gblur=sigma=10,eq=brightness=-.085,scale=1920:1080,setsar=1[{name}fill]')
        graph.append(f'[{name}fill][{name}fg]overlay=(W-w)/2:(H-h)/2:shortest=1[{name}]')

    sound = False
    if shot['video']:
        source = Path(shot['_path'])
        info,sound = media._tracks(source)
        conversion = ''
        if info.get('color_transfer') in media._HDR:
            media.require_hdr_filters()
            conversion = media._to_sdr(info, movie=True)+','
        add(*media._LOCAL_INPUT,'-ss',str(shot['at']),'-t',str(shot['end']-shot['at']),'-i',os.fspath(source))
        fps = 'fps=30:start_time=0:round=up:eof_action=pass,'
        if shot.get('speed',1) > 1:
            # Read the entire source span, drop frames before tone mapping; keep output at 30fps.
            frame(0,'image',f"settb=AVTB,setpts=(PTS-STARTPTS)/{shot['speed']},"+fps+conversion)
        else:
            frame(0,'image',conversion+'setpts=PTS-STARTPTS,'+fps)
        graph.append(f'[image]tpad=stop_mode=clone:stop_duration=0.16,trim=end_frame={n}[base]')
    else:
        frame(still(shot,'.jpg'),'image')
        if style=='memory':
            sweep = f'0.036*(1-cos(PI*on/{max(1,n-1)}))/2'
            zoom = '1.036-'+sweep if previous and shot['offset']+n==total else '1+'+sweep
            graph.append(f"[image]scale=3840:2160,format=yuv444p,zoompan=z='{zoom}':"
                         f"x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d={n}:s=1920x1080:fps=30,"
                         "format=yuv420p,setsar=1[base]")
        else:
            graph.append(f'[image]tpad=stop_mode=clone:stop={n-1}[base]')
    current = 'base'
    if previous and style=='memory' and (not previous['video'] or not shot['video']):
        fade = min(.4,seconds*.24,previous['frames']/FPS*.3)
        idx = add('-threads','1','-ss',str(max(0,(previous['frames']-2)/FPS)),
                  '-i',os.fspath(previous['part']))
        graph.append(f'[{idx}:v]trim=end_frame=1,setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop=14,'
                     f'format=yuva420p,fade=t=out:st=0:d={fade:.5f}:alpha=1[prior]')
        graph.append('[base][prior]overlay=eof_action=pass:repeatlast=0[dissolve]')
        current = 'dissolve'
    if 'cutaway' in shot:
        frame(still(shot['cutaway'],'.cut.jpg'),'photo')
        graph.append(f'[photo]tpad=stop_mode=clone:stop=49,setpts=PTS-STARTPTS+{n-48}/30/TB[bridge]')
        graph.append(f'[{current}][bridge]overlay=eof_action=pass[diary]')
        current = 'diary'
    intro = min({'memory':3.2,'reel':2.1,'diary':2.75}[style],total/FPS*.85)
    if offset < intro:
        idx = add('-framerate','30','-i',os.fspath(title))
        fade = min(.12 if style=='reel' else .4,intro*.25)
        # Show the title over the real image from frame zero, including on naturally dark footage.
        # Use the movie clock so its fade-out can span several short shots.
        graph.append(f'[{idx}:v]format=yuva420p,tpad=stop_mode=clone:stop={math.ceil(intro*FPS)},'
                     f'setpts=PTS+{offset:.6f}/TB,'
                     f'fade=out:st={intro-fade:.5f}:d={fade:.5f}:alpha=1,setpts=PTS-STARTPTS[caption]')
        graph.append(f'[{current}][caption]overlay=eof_action=pass:repeatlast=0[title]')
        current = 'title'
    fades = ''
    # The opening frame doubles as the poster in share previews: never fade it up from black.
    if shot['offset']+n==total:
        fade = min(seconds*.28,{'memory':1.0,'reel':.2,'diary':.5}[style])
        fades += f'fade=t=out:st={seconds-fade:.6f}:d={fade:.6f},'
    graph.append(f'[{current}]{fades}format=yuv420p,setsar=1,setparams=range=tv:colorspace=bt709:'
                 'color_primaries=bt709:color_trc=bt709,sidedata=mode=delete[v]')
    idx = 0 if sound else add('-f','lavfi','-i','anullsrc=r=48000:cl=stereo')
    fade = min(.04,seconds/4)
    tempo = ''
    rate = shot.get('speed', 1)
    if sound and rate > 1:
        # Pitch-preserving stages, each within atempo's non-skipping range.
        while rate > 2:
            tempo += 'atempo=2,'
            rate /= 2
        tempo += f'atempo={rate},asetpts=N/SR/TB,'
    graph.append(f'[{idx}:a:0]aresample=48000:async=1:first_pts=0,{tempo}apad,atrim=end_sample={n*1600},'
                 f'afade=t=in:d={fade:.5f},afade=t=out:st={seconds-fade:.6f}:d={fade:.5f}[a]')
    media._run([*args,'-filter_complex',';'.join(graph),'-map','[v]','-map','[a]',
                '-t',str(seconds),'-map_metadata','-1','-map_chapters','-1','-c:v','libx264','-threads','3',
                '-preset','veryfast','-crf','18.5','-maxrate','16M','-bufsize','21M','-bf','0','-g','60',
                '-pix_fmt','yuv420p',*media._SDR_TAGS,'-c:a','pcm_s16le','-ar','48000','-ac','2',
                '-f','matroska',os.fspath(dest)],900)
    return bool(sound)


def _selection(keys, by_event):
    current = highlights.index(private=True, by_event=by_event)['events']
    wanted = set(keys)
    tiles, titles = [], []
    counts = {}
    for event in current:
        first = event['tiles'][0]
        day = event.get('day') or (first['time'][:10] if first.get('source')!='文件修改时间' else '')
        key = (day, event['title'].casefold())
        counts[key] = counts.get(key, 0) + 1
        picked = [t for t in event['tiles'] if t['pick_key'] in wanted]
        if picked:
            titles.append(event['title'])
            tiles.extend(dict(t, _event=event['id'], _event_title=event['title'], _event_day=day,
                              _event_number=counts[key]) for t in picked)
    if (not tiles or len(wanted) != len(keys) or len(tiles) != len(keys)
            or {t['pick_key'] for t in tiles} != wanted):
        raise ValueError('已选素材或区间有变化，请刷新素材库后重新勾选。')
    tiles.sort(key=lambda t: (t['_sort'], t['name'], t['at']))
    title = titles[0] if len(titles)==1 else 'VLOG'
    return tiles, ' '.join(title.split())[:360] or 'VLOG', _stamp(tiles)


def _stamp(tiles):
    times = sorted(t['time'] for t in tiles if t['time'] and t['source']!='文件修改时间')
    titles = {t['_event'] for t in tiles}
    stamp = ''
    if times:
        stamp = times[0][:16] if len(titles)==1 else times[0][:10]
        if times[-1][:10]!=times[0][:10]:
            stamp = times[0][:10]+'  –  '+times[-1][:10]
        if any(t['source']=='文件名时间' for t in tiles):
            stamp = '约  '+stamp
    return stamp


def _options(tiles, by_event, brief, ticket):
    if ticket:
        opts=movie_assist.resolve(ticket, tiles, by_event, brief)
        if movie_brief.wants_original_speed(brief):
            opts.update(original_speed=True, notes=[*opts['notes'], '保留原速'])
        return opts
    opts=movie_brief.parse(brief)
    if brief and not opts['notes']:
        raise ValueError('本机没识别到可执行的要求。可交给 ChatGPT 编排，或换成时长、节奏、配乐等要求。')
    return opts


def describe(keys, by_event, brief, ticket='', ask=False):
    tiles,_,_ = _selection(keys,by_event)
    if ask:
        return movie_assist.request(tiles,by_event,brief)
    opts=_options(tiles,by_event,brief,ticket)
    versions={}
    for style in STYLES:
        try:
            _,versions[style]=movie_brief.plan(tiles,style,opts)
        except ValueError as err:
            versions[style]={'error':str(err)}
    return dict(versions=versions,notes=opts['notes'])


def _render(tiles, folder, progress=None, *, title, stamp, style='memory', report=None, opts=None):
    total_items=len(tiles)
    music='default'
    if opts:
        shots,meta=movie_brief.plan(tiles,style,opts)
        title, music, total_items=meta['title'],meta['music'],meta['count']
        included=[t for s in shots for t in (s,s.get('cutaway')) if t]
        stamp=_stamp(included)
    else:
        shots=movie_styles.timeline(tiles,style)
    frames = sum(s['frames'] for s in shots)
    total = frames / FPS
    paths, verified = [], {}
    art = movie_styles.cover(folder, style, title, stamp)
    previous = None
    has_sound = False
    done = 0
    for i, shot in enumerate(shots):
        if progress:
            progress(done,total_items)
        for tile in (shot, shot.get('cutaway')):
            if not tile:
                continue
            path = Path(tile['_path'])
            journal.check_parents(path)
            if is_link(path) or not path.is_file():
                raise ValueError('素材已移动，请刷新素材库。')
            info = path.stat()
            sig = (info.st_size, info.st_mtime_ns, info.st_ino)
            if path not in verified:
                if journal.digest(path) != tile['_hash']:
                    raise ValueError('原文件已更改，请重新核对。')
                verified[path] = sig
            if verified[path] != sig:
                raise ValueError('原文件已更改，请重新核对。')
        dest = folder/f'part{i}.mkv'
        has_sound |= _piece(shot,dest,style,art,frames,previous)
        shot['part'] = dest
        previous = shot
        paths.append("file '" + dest.name + "'")
        done += 1 + int('cutaway' in shot)
    if progress:
        progress(done,total_items)
    manifest = folder/'cuts.txt'
    manifest.write_text('\n'.join(paths)+'\n',encoding='ascii')
    output = folder / 'event.mp4'
    music, audio_graph = movie_styles.soundtrack(style,total,folder/'score.wav',music)
    if progress:
        progress(done,total_items)
    media._run(['ffmpeg','-v','error','-nostdin','-n','-xerror','-protocol_whitelist','file',
                '-f','concat','-safe','1','-i',os.fspath(manifest),*music,'-filter_complex_threads','2',
                '-filter_complex',audio_graph,'-map','0:v:0','-map','[mix]',
                '-c:v','copy',*media._SDR_TAGS,'-c:a','aac','-b:a','192k','-ar','48000','-ac','2',
                '-movflags','+faststart','-map_metadata','-1','-map_chapters','-1',os.fspath(output)],900)
    video, audio = media._tracks(output)
    if not media.is_sdr(video):
        raise ValueError('成片色彩信息不完整，请检查本地 FFmpeg。')
    if not audio or any(abs(float(s['duration'])-total) > .12 + len(tiles)*.002 for s in (video,audio)):
        raise ValueError('成片时长校验失败，请检查素材。')
    if report is not None:
        report.update(count=total_items,title=title,seconds=total, sound=has_sound, shortened=sum('trimmed' in s for s in shots),
                      bridges=sum('cutaway' in s for s in shots),speed_note=movie_styles.speed_note(shots))
    return output


@contextmanager
def movie(keys, progress=None, by_event=False, style='memory', report=None, brief='', ticket=''):
    with tempfile.TemporaryDirectory(prefix='curator-event-') as folder:
        # A just-closed preview may still be finishing its current piece.
        if not _LOCK.acquire(timeout=60 if progress else 0):
            raise RuntimeError('有一条成片正在生成，请稍后再试。')
        try:
            tiles,title,stamp = _selection(keys,by_event)
            opts=_options(tiles,by_event,brief,ticket) if brief or ticket else None
            try:
                path = _render(tiles, Path(folder), progress, title=title, stamp=stamp, style=style, report=report, opts=opts)
            except (OSError, subprocess.SubprocessError, KeyError, StopIteration, TypeError):
                raise RuntimeError('成片失败，请检查原片、系统字体、本地 FFmpeg 和可用空间。') from None
            _selection(keys,by_event)
            for part in Path(folder).iterdir():
                if part != path and part.is_file():
                    with suppress(OSError):
                        part.unlink(missing_ok=True)
        finally:
            _LOCK.release()
        yield path

# A preview is leased by the open dialog. A missing client must not leave
# temporary media behind. The browser never supplies a source or output path.
_CONDITION = threading.Condition()
_JOBS = {}
_LEASE = 180


class _Preview:
    def __init__(self, keys, by_event, style, brief, ticket):
        self.brief, self.ticket = brief, ticket
        self.style = style
        self.report = {}
        self.by_event = by_event
        self.keys = keys
        self.key = secrets.token_hex(20)
        self.expires = time.monotonic() + _LEASE
        self.output = None
        self.readers = 0
        self.done = self.total = 0
        self.error = None
        self.closed = False

    def active(self):
        return not self.closed and time.monotonic() < self.expires

    def checkpoint(self, done, total):
        with _CONDITION:
            if not self.active():
                raise RuntimeError('成片预览已关闭。')
            self.done, self.total = done, total

    def run(self):
        try:
            with movie(self.keys, self.checkpoint, self.by_event, self.style, self.report, self.brief, self.ticket) as output:
                with _CONDITION:
                    self.output = output
                    while self.active():
                        _CONDITION.wait(max(0, self.expires - time.monotonic()))
                    self.closed = True
                    # Let an ongoing browser download finish after dialog close.
                    while self.readers:
                        _CONDITION.wait()
        except (RuntimeError, ValueError) as exc:
            with _CONDITION:
                self.error = str(exc) or '成片失败，请检查本地素材。'
        except Exception:
            with _CONDITION:
                self.error = '本机生成失败，请检查原片、临时空间和 FFmpeg。'
        finally:
            with _CONDITION:
                self.output = None
                _CONDITION.notify_all()

    def status(self):
        self.expires = time.monotonic() + _LEASE
        return dict(job=self.key, done=self.done, total=self.total,
                    ready=self.output is not None, error=self.error, style=self.style,
                    details=dict(self.report) if self.output else {})


def rendering():
    with _CONDITION:
        return any(job.active() and not job.error and not job.output for job in _JOBS.values())


def start_preview(keys, by_event=False, style='memory', brief='', ticket=''):
    if style not in STYLES:
        raise ValueError('请选择成片风格。')
    with _CONDITION:
        # Keep up to three completed styles for a single selection until dialog close.
        for token, previous in list(_JOBS.items()):
            if not previous.active() or previous.error:
                _JOBS.pop(token)
                continue
            if (previous.keys == keys and previous.by_event == by_event
                    and previous.brief == brief and previous.ticket == ticket):
                if previous.style == style:
                    return previous.status()
                if previous.output:
                    continue
            raise RuntimeError('已有成片任务，请等它完成或关闭预览。')
        job = _Preview(keys, by_event, style, brief, ticket)
        _JOBS[job.key] = job
        threading.Thread(target=job.run, daemon=True).start()
        return job.status()


def _get(key):
    job = _JOBS.get(key)
    if not job or not job.active():
        raise ValueError('临时预览已过期，请重新生成。')
    return job


def preview_status(key):
    with _CONDITION:
        return _get(key).status()


def close_preview(key):
    with _CONDITION:
        job = _JOBS.pop(key, None)
        if job:
            job.closed = True
            _CONDITION.notify_all()


@contextmanager
def preview_file(key):
    with _CONDITION:
        job = _get(key)
        if not job.output:
            raise ValueError('成片尚未完成。')
        job.expires = time.monotonic() + _LEASE
        job.readers += 1
    try:
        yield job.output
    finally:
        with _CONDITION:
            job.readers -= 1
            _CONDITION.notify_all()
