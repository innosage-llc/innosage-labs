"""Render reviewed intervals from one local recording into a private MP4."""
from fractions import Fraction
import json
import os
import subprocess

from platform_io import Path, run_media_process


_LOCAL_INPUT = ['-protocol_whitelist', 'file', '-format_whitelist', 'mov,avi,matroska,webm']
_HDR = ('arib-std-b67', 'smpte2084')
_SDR_TAGS = ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
             '-color_range', 'tv']


def _run(args, timeout):
    return run_media_process(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, timeout=timeout, check=True).stdout


def _tracks(path):
    data = _run(['ffprobe', '-v', 'error', *_LOCAL_INPUT, '-show_entries',
                 'stream=codec_type,r_frame_rate,nb_frames,duration,color_transfer,color_primaries,'
                 'color_space,color_range:stream_disposition=attached_pic',
                 '-of', 'json', os.fspath(path)], 30)
    streams = json.loads(data)['streams']
    video = next(s for s in streams if s['codec_type'] == 'video'
                 and not s.get('disposition', {}).get('attached_pic'))
    audio = next((s for s in streams if s['codec_type'] == 'audio'), None)
    return video, audio


def copy_profile(path):
    """Distinguish old HDR receipts without invalidating pre-existing SDR copies."""
    try:
        video, _ = _tracks(path)
    except (OSError, subprocess.SubprocessError, KeyError, StopIteration, ValueError):
        raise RuntimeError('无法核对原片色彩信息，未复用旧副本。') from None
    if video.get('color_transfer') == 'arib-std-b67':
        return 'hlg-to-bt709-v2'
    return 'hdr-to-bt709-v1' if video.get('color_transfer') in _HDR else None


def require_hdr_filters():
    filters_available = _run(['ffmpeg', '-hide_banner', '-filters'], 20).split()
    if not all(name in filters_available for name in (b'zscale', b'tonemap', b'sidedata')):
        raise RuntimeError('此原片是 HDR。请使用带 zscale、tonemap 和 sidedata 的 FFmpeg 生成预览或精选。')


def is_sdr(video):
    return (video.get('color_range') == 'tv' and all(
        video.get(k) == 'bt709' for k in ('color_space', 'color_primaries', 'color_transfer')))


def _to_sdr(video, *, movie=False):
    # Use the HLG/PQ base layer, including iPhone Dolby Vision profile 8.4.
    # Convert before quantizing or blending. Changing stream tags alone clips highlights.
    hlg = video['color_transfer'] == 'arib-std-b67'
    # Keep one shoulder across all cuts for HLG. For PQ use its mastering peak.
    npl, peak = (160, 16) if hlg else (100, 0)
    # Linear HLG diffuse highlights can exceed 2 well before specular white.
    # Keep channel ratios through the shoulder instead of blending them to grey.
    # Use the same transform for the player, saved excerpts and the movie.
    desat = 0 if hlg else (4 if movie else 2)
    defaults = []
    if video.get('color_space') in (None, 'unknown', 'unspecified'):
        defaults.append('colorspace=bt2020nc')
    if video.get('color_primaries') in (None, 'unknown', 'unspecified'):
        defaults.append('color_primaries=bt2020')
    init = 'setparams=' + ':'.join(defaults) + ',' if defaults else ''
    return (f'{init}zscale=t=linear:npl={npl},format=gbrpf32le,zscale=p=bt709,'
            f'tonemap=tonemap=hable:desat={desat}:peak={peak},'
            'zscale=p=bt709:t=bt709:m=bt709:r=tv:dither=error_diffusion,'
            'format=yuv420p,sidedata=mode=delete' + (',eq=saturation=1.055' if movie and not hlg else ''))


def render(source: Path, dest: Path, intervals: list[tuple[float, float]]) -> None:
    """The caller validates ordered picks and owns the new temporary file, including cleanup."""
    try:
        source, dest = source.absolute(), dest.absolute()
        video, audio = _tracks(source)
        hdr = video.get('color_transfer') in _HDR
        if hdr:
            require_hdr_filters()
        conversion = _to_sdr(video) if hdr else 'format=yuv420p'
        # A common clock makes the outgoing frame addressable even on variable-rate footage.
        fps = min(60, max(30, round(Fraction(video['r_frame_rate']))))
        args = ['ffmpeg', '-nostdin', '-v', 'error', '-n', '-xerror', '-abort_on',
                'empty_output_stream', '-filter_complex_threads', '2']
        filters, pictures, sounds = [], [], []
        elapsed, frames = 0., 0
        for i, (start, end) in enumerate(intervals):
            # Decode a small lead-in to include the frame on screen at a sub-frame cut.
            lead = min(1., start)
            span = end - start
            args += [*_LOCAL_INPUT, '-threads', '2', '-ss', f'{start-lead:.6f}',
                     '-t', f'{lead+span:.6f}', '-i', os.fspath(source)]
            elapsed += span
            count = max(1, round(elapsed * fps) - frames)
            frames += count
            filters.append(f'[{i}:V:0]setpts=PTS-{lead:.6f}/TB,'
                           f'fps={fps}:start_time=0:round=up:eof_action=pass,'
                           f'tpad=stop_mode=clone:stop=1,trim=end_frame={count},'
                           f'pad=ceil(iw/2)*2:ceil(ih/2)*2,{conversion}[clip{i}]')
            picture = f'[clip{i}]'
            if i and start > intervals[i-1][1] + .08 and count > 1:
                # Repeat just the previous final frame over the incoming picture.
                # Keep both full timelines. Only opacity changes during the seek.
                fade = min(.22, (count - 1) / fps)
                filters.append(f'{pictures[-1]}split[out{i}][tail{i}]')
                pictures[-1] = f'[out{i}]'
                filters.append(f'[tail{i}]trim=start_frame={previous_count-1},setpts=PTS-STARTPTS[hold{i}]')
                filters.append(f"{picture}[hold{i}]blend=enable='lt(t,{fade})':"
                               f"all_expr='A+(B-A)*(1+cos(PI*T/{fade}))/2'[fade{i}]")
                picture = f'[fade{i}]'
            pictures.append(picture)
            previous_count = count
            if audio:
                # An excerpt past the sound track ends up entirely padded, with no input PTS.
                filters.append(f'[{i}:a:0]asetpts=PTS-{lead:.6f}/TB,aresample=48000:async=1:first_pts=0,'
                               f'atrim=duration={span:.6f},apad=whole_dur={span:.6f},asetpts=N/SR/TB[a{i}]')
                sounds.append(f'[a{i}]')

        filters.append(''.join(pictures) + f'concat=n={len(pictures)}:v=1:a=0,setpts=N/({fps}*TB)[v]')
        maps = ['-map', '[v]']
        if hdr:
            maps.extend(_SDR_TAGS)
        if sounds:
            filters.append(''.join(sounds) + f'concat=n={len(sounds)}:v=0:a=1[a]')
            maps += ['-map', '[a]', '-c:a', 'aac', '-b:a', '192k']
        _run([*args, '-filter_complex', ';'.join(filters), *maps, '-map_metadata', '-1',
              '-map_chapters', '-1', '-c:v', 'libx264', '-threads', '2', '-preset', 'veryfast',
              '-crf', '18', '-movflags', '+faststart', '-protocol_whitelist', 'file',
              '-f', 'mp4', os.fspath(dest)], 900)
        picture, sound = _tracks(dest)
        if hdr and not is_sdr(picture):
            raise RuntimeError('精选的 HDR 转换未通过色彩检查，未保存副本。')
        if int(picture['nb_frames']) != frames or (audio and
                (not sound or abs(float(sound['duration']) - elapsed) > .05)):
            raise ValueError
    except (OSError, subprocess.SubprocessError, KeyError, StopIteration, ValueError, ZeroDivisionError):
        raise RuntimeError('无法生成完整的精选视频，请检查原视频和本地 FFmpeg。') from None
