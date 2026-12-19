"""Local-only benchmark. No uploads. Run with an optional path to a short camera clip."""
import re
from pathlib import Path
import statistics
import subprocess
import sys
import tempfile
import time
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'skill' / 'is-photo-curator' / 'scripts'))
import preview_media
import video_analysis
import video_progress as vp


def ff(*args):
    return subprocess.run(['ffmpeg', '-nostdin', '-hide_banner', *args], check=True,
                          stderr=subprocess.PIPE, text=True, timeout=300).stderr


def ffprobe_rate(out):
    return subprocess.check_output(['ffprobe', '-v', 'error', '-select_streams', 'v:0',
                                    '-show_entries', 'stream=bit_rate', '-of', 'csv=p=0', str(out)],
                                   text=True, timeout=30).strip()


def compare(source, folder):
    # Same input, tone mapping, dimensions, audio and container. Only replace the video encoder.
    original = vp.run_pass
    def run(args, *other, **kwargs):
        if codec != 'x264':
            rate = ['-q:v', '65'] if codec == 'vt' else ['-b:v', str(bitrate)]
            args = args[:args.index('libx264')] + [
                'h264_videotoolbox', '-allow_sw', '0', '-pix_fmt', 'yuv420p', *rate
            ] + args[args.index('-crf') + 2:]
        return original(args, *other, **kwargs)

    timings = {'x264': [], 'vt': [], 'vt-rate': []}
    for codec in ('x264', 'vt', 'vt-rate', 'vt-rate', 'vt', 'x264'):
        out = folder / (codec + '.mp4')
        out.unlink(missing_ok=True)
        with patch.object(vp, 'run_pass', run):
            start = time.monotonic()
            preview_media.encode(source, out)
            elapsed = time.monotonic() - start
        timings[codec].append(elapsed)
        if codec == 'x264':
            bitrate = int(ffprobe_rate(out))
            print('x264 target bps', bitrate)
        print(codec, round(elapsed, 2), out.stat().st_size, flush=True)
    vf = preview_media.filters(source, 1280)[0]
    for name, seconds in timings.items():
        out = folder / (name + '.mp4')
        log = ff('-i', str(source), '-i', str(out), '-filter_complex',
                 f'[0:v]{vf},setpts=PTS-STARTPTS[ref];[1:v]setpts=PTS-STARTPTS[test];'
                 '[test][ref]ssim=shortest=1', '-an', '-f', 'null', '-')
        info = video_analysis.probe(out)
        cuts = video_analysis.inspect_scene(out)[0]
        print(name, 'mean seconds', round(statistics.mean(seconds), 2), 'bytes', out.stat().st_size,
              'seconds', round(info['duration'], 3), 'audio', info['has_audio'],
              'SSIM', re.findall(r'All:([0-9.]+)', log)[-1], 'cuts', cuts[:15], flush=True)


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        if len(sys.argv) > 1:
            source = Path(sys.argv[1]).resolve()
        else:
            source = folder / 'synthetic.mp4'
            ff('-f', 'lavfi', '-i', 'testsrc2=s=1920x1080:r=30:d=12', '-f', 'lavfi', '-i',
               'sine=duration=12', '-vf', "negate=enable='between(t,4,7.99)'",
               '-c:v', 'libx264', '-threads', '3', '-preset', 'ultrafast', '-c:a', 'aac', str(source))
        compare(source, folder)
