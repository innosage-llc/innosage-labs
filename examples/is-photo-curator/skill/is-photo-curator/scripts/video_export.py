"""Render reviewed intervals from one local recording into a private MP4."""
from fractions import Fraction
import json
import os
import subprocess

from platform_io import Path


_LOCAL_INPUT = ['-protocol_whitelist', 'file', '-format_whitelist', 'mov,avi']


def _run(args, timeout):
    return subprocess.run(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, timeout=timeout, check=True).stdout


def _tracks(path):
    data = _run(['ffprobe', '-v', 'error', *_LOCAL_INPUT, '-show_entries',
                 'stream=codec_type,r_frame_rate,nb_frames,duration:stream_disposition=attached_pic',
                 '-of', 'json', os.fspath(path)], 30)
    streams = json.loads(data)['streams']
    video = next(s for s in streams if s['codec_type'] == 'video'
                 and not s.get('disposition', {}).get('attached_pic'))
    audio = next((s for s in streams if s['codec_type'] == 'audio'), None)
    return video, audio


def render(source: Path, dest: Path, intervals: list[tuple[float, float]]) -> None:
    """The caller validates ordered picks and owns the new temporary file, including cleanup."""
    try:
        source, dest = source.absolute(), dest.absolute()
        video, audio = _tracks(source)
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
                           f'pad=ceil(iw/2)*2:ceil(ih/2)*2,format=yuv420p[clip{i}]')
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
        if sounds:
            filters.append(''.join(sounds) + f'concat=n={len(sounds)}:v=0:a=1[a]')
            maps += ['-map', '[a]', '-c:a', 'aac', '-b:a', '192k']
        _run([*args, '-filter_complex', ';'.join(filters), *maps, '-map_metadata', '-1',
              '-map_chapters', '-1', '-c:v', 'libx264', '-threads', '2', '-preset', 'veryfast',
              '-crf', '18', '-movflags', '+faststart', '-protocol_whitelist', 'file',
              '-f', 'mp4', os.fspath(dest)], 900)
        picture, sound = _tracks(dest)
        if int(picture['nb_frames']) != frames or (audio and
                (not sound or abs(float(sound['duration']) - elapsed) > .05)):
            raise ValueError
    except (OSError, subprocess.SubprocessError, KeyError, StopIteration, ValueError, ZeroDivisionError):
        raise RuntimeError('无法生成完整的精选视频，请检查原视频和本地 FFmpeg。') from None
