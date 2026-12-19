"""Local display derivatives. Keep analysis inputs, edit fingerprints and originals intact."""
from contextlib import nullcontext
from functools import lru_cache
import json
import os
import threading
import uuid

import journal
import video_export as media
import video_progress as vp
from platform_io import Path, file_lock, is_link

HERE = Path(__file__).resolve().parent
VERSION = 'sdr3'
PHOTO_VERSION = 'sdr2'  # Video tone mapping does not change the still-photo decoder.
_locks = [threading.Lock() for _ in range(67)]
_pool = threading.BoundedSemaphore(2)


@lru_cache(maxsize=512)
def _source_video(source, device, inode, size, stamp, changed):
    # Only source stream metadata. Never reuse verification of an encoded output.
    return media._tracks(source)[0]


_probe_lock = threading.Lock()


@lru_cache(maxsize=512)
def _profile(*identity):
    info = _source_video(*identity)
    return _color(info), media.is_sdr(info)


def _lookup(source, read):
    # Concurrent first frames share the same probe and HDR capability check.
    with _probe_lock:
        st = source.stat()
        return read(source, st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns)


def _color(info):
    if info.get('color_transfer') in media._HDR:
        media.require_hdr_filters()
        return media._to_sdr(info)
    if info.get('color_primaries') == 'smpte432' and info.get('color_transfer') in ('bt709','iec61966-2-1'):
        return ('zscale=p=bt709:t=bt709:m=bt709:r=tv:dither=error_diffusion,'
                'format=yuv420p,sidedata=mode=delete')
    return ''


def is_hlg(source):
    return _lookup(source, _source_video).get('color_transfer')=='arib-std-b67'


def conversion(source):
    return _lookup(source, _profile)[0]


def _filters(color, width):
    shape = f'scale={width}:{width}:force_original_aspect_ratio=decrease:force_divisible_by=2'
    # Preserve the 10-bit base layer through resizing. Transform before 8-bit output.
    if color:
        return shape+','+color, media._SDR_TAGS
    return shape+',format=yuv420p', []


def filters(source, width):
    return _filters(conversion(source), width)


def encode(source, target, width=1280, seek=None, span=None, audio=True, *, strip=None):
    vf, tags = filters(source,width)
    args = ['ffmpeg','-nostdin','-v','error','-n','-threads','3','-filter_threads','2',
            *media._LOCAL_INPUT]
    if seek is not None:
        args += ['-ss',str(seek)]
    args += ['-i',os.fspath(source)]
    if strip:
        # Split after the display transform: one decode and one tone map.
        graph = (f'[0:V:0]{vf},split=2[player][tap];'
                 f"[tap]select='gte(t-start_t,selected_n*{strip.interval:.9f})',"
                 'scale=240:180:force_original_aspect_ratio=decrease:force_divisible_by=2[thumbs]')
        args += ['-filter_complex_threads','2','-filter_complex',graph,'-map','[player]']
    else:
        args += ['-map','0:V:0','-vf',vf]
    if span is not None:
        args += ['-t',str(span)]
    args += ['-map','0:a:0?','-c:a','aac','-ac','2','-ar','48000'] if audio else ['-an']
    args += ['-map_metadata','-1','-map_chapters','-1','-fps_mode','vfr',
             '-c:v','libx264','-pix_fmt','yuv420p','-threads','3',
             '-preset','veryfast','-crf','22',*tags,'-movflags','+faststart',os.fspath(target)]
    if strip:
        pattern = os.fspath(strip.folder).replace('%','%%') + os.sep + '%02d.jpg'
        args += ['-map','[thumbs]','-an','-frames:v','10','-fps_mode','vfr','-c:v','mjpeg',
                 '-threads','1','-q:v','4','-f','image2','-atomic_writing','1','-start_number','12',pattern]
    vp.run_pass(args, 'skim' if span else 'play', span=span, offset=seek or 0, timeout=900, strip=strip)
    vp.step('verify')
    if not target.stat().st_size:
        raise ValueError('未生成可播放的预览')
    if tags and not media.is_sdr(media._tracks(target)[0]):
        raise ValueError('预览色彩转换未通过校验')


def still(source, target, at, width=960):
    color, sdr = _lookup(source, _profile)
    vf, tags = _filters(color,width)
    if tags or sdr:
        vf += ',scale=iw:ih:in_color_matrix=bt709:out_color_matrix=bt601:out_range=full'
    media._run(['ffmpeg','-nostdin','-v','error','-threads','2','-filter_threads','2',
                *media._LOCAL_INPUT,'-ss',str(at),'-i',os.fspath(source),'-map','0:V:0',
                '-frames:v','1','-vf',vf,'-threads','1','-q:v','3','-y',os.fspath(target)],45)
    if not target.is_file() or not target.stat().st_size:
        raise ValueError('未读取到视频画面')


def _target(digest, key):
    path = HERE/'display-previews'/VERSION/digest
    target = path/key
    if (len(digest)!=64 or any(c not in '0123456789abcdef' for c in digest)
            or Path(key).name!=key or target.suffix not in ('.jpg','.mp4')):
        raise ValueError('预览路径异常')
    journal.check_parents(target)
    if is_link(target) or any(is_link(x) for x in (path,path.parent,path.parent.parent)):
        raise ValueError('预览路径异常')
    return target


def _reuse_file(item):
    # The digest directory and display version scope this decision to one input
    # and one conversion policy. Never change the original review's fingerprints.
    path = _target(item['sha256'], 'play.mp4').with_name('reuse.json')
    if is_link(path):
        raise ValueError('预览记录路径异常')
    return path


def reuse_original_preview(item):
    path = _reuse_file(item)
    if path.is_file():
        try:
            return journal.load(path) == {'from': item['analysis'].get('display_version')}
        except (OSError, ValueError):
            pass
    return False


def _ready(path):
    return path.is_file() and path.stat().st_size > 0


def pending_playback(item):
    a = item.get('analysis') or {}
    if not a or a.get('display_version') == VERSION or item.get('preview_unavailable'):
        return False
    path = _target(item['sha256'], 'play.mp4')
    return not _ready(path) and not reuse_original_preview(item)


def _pictures(item):
    yield from (frame['file'] for frame in item['analysis'].get('frames', []))
    poster = (item.get('segments', {}).get('representative') or {}).get('poster')
    if poster:
        yield poster


def pending_display(item):
    """Check cached files only. Never probe or transcode during event navigation."""
    a = item.get('analysis') or {}
    if not a or item.get('preview_unavailable') or a.get('display_version') == VERSION:
        return False
    player = _target(item['sha256'], 'play.mp4')
    if not _ready(player):
        return not reuse_original_preview(item)
    # Only scan the validated directory once. The event desk calls this
    # for every recording on navigation, including large Windows libraries.
    missing = set(_pictures(item))
    if missing:
        with os.scandir(player.parent) as files:
            for entry in files:
                if (entry.name in missing and entry.is_file(follow_symlinks=False)
                        and entry.stat(follow_symlinks=False).st_size):
                    missing.remove(entry.name)
    return bool(missing)


def prepare_display(source, item, directory):
    """Upgrade an already reviewed clip. A compatible older copy needs no second MP4."""
    original = directory / 'play.mp4'
    if not _ready(original) or is_link(original):
        raise RuntimeError('原有播放预览不可用')
    player = legacy_video(source, item, 'play.mp4', original)
    if player == original:
        path = _reuse_file(item)
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        tmp = path.with_name(uuid.uuid4().hex+'.tmp')
        try:
            with tmp.open('x', encoding='utf-8') as output:
                json.dump({'from':item['analysis'].get('display_version')}, output)
            os.replace(tmp, path)
        finally:
            tmp.unlink(missing_ok=True)
    else:
        pictures = list(_pictures(item))
        for n, name in enumerate(pictures):
            vp.step('display', picture=n+1, pictures=len(pictures))
            legacy_video(source, item, name, directory/name)
    if pending_display(item):
        raise RuntimeError('视频预览或胶片未生成完整')


def cached(source, digest, key, render):
    target = _target(digest, key)
    if target.is_file() and target.stat().st_size:
        return target
    path = target.parent
    path.mkdir(parents=True,exist_ok=True,mode=0o700)
    # A background review and a browser can request the same upgrade in separate processes.
    guard = path/'play.lock'
    if key == 'play.mp4' and is_link(guard):
        raise ValueError('预览锁路径异常')
    lock = file_lock(guard, wait=True) if key == 'play.mp4' else nullcontext()
    with _locks[hash(str(target))%len(_locks)], lock:
        if target.is_file() and target.stat().st_size:
            return target
        tmp = path/(uuid.uuid4().hex+target.suffix)
        try:
            with _pool:
                if journal.digest(source)!=digest:
                    raise RuntimeError('原件已改变，请重新扫描')
                render(tmp)
                if not tmp.stat().st_size or journal.digest(source)!=digest:
                    raise RuntimeError('生成预览时原件发生变化')
                os.replace(tmp,target)
            return target
        finally:
            tmp.unlink(missing_ok=True)


def live(source, digest):
    return cached(source,digest,'live.mp4',lambda out:encode(source,out,960))


def legacy_video(source, item, name, fallback):
    """Correct older HDR playback without invalidating a saved owner's cut list."""
    a = item['analysis']
    if a.get('display_version')==VERSION:
        return fallback
    # Don't probe the original again before each Range request or cached thumbnail.
    target = _target(item['sha256'], name)
    if target.is_file() and target.stat().st_size:
        return target
    if reuse_original_preview(item):
        return fallback
    # sdr2 already handled SDR, P3 and PQ. Re-render only affected HLG copies.
    if a.get('display_version')=='sdr2' and not is_hlg(source):
        return fallback
    if not conversion(source):
        return fallback
    digest = item['sha256']
    if name in ('play.mp4','skim.mp4'):
        opts = dict(width=540,seek=a.get('skim_start',0),span=a.get('skim_seconds',7),audio=False) if name=='skim.mp4' else {}
        return cached(source,digest,name,lambda out:encode(source,out,**opts))
    at = next((f['at'] for f in a['frames'] if f['file']==name),None)
    rep = item.get('segments',{}).get('representative',{})
    if at is None and rep.get('poster')==name:
        at = rep.get('poster_at', (rep['at']+rep['end'])/2)
    if at is not None:
        return cached(source,digest,name,lambda out:still(source,out,at))
    return fallback


def thumbnail(data, ident, fallback):
    import portable_images
    import video_review as vr
    item=next((i for i in data.get('items',[]) if i.get('id')==ident),None)
    if not item or not item.get('sha256') or item.get('kind') not in ('photo','video','video_unverified'):
        return fallback
    source=Path(vr.archive_locations(data).get(item['path'],item['path']))
    if not vr.source_current(dict(item,path=str(source))):
        return fallback
    if item['kind']=='photo':
        if item.get('live_cover_source')=='video' or item.get('display_version')==PHOTO_VERSION:
            return fallback
        return cached(source,item['sha256'],'photo.jpg',lambda out:portable_images.preview(source,out))
    if not (item.get('video_metadata') or {}).get('has_video_stream') or not conversion(source):
        return fallback
    return cached(source,item['sha256'],'poster.jpg',lambda out:still(source,out,0.3,640))
