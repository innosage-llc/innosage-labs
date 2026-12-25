"""Self-contained synthetic faces with quiet local changes, plus a matched still control.

Ported from legacy v1 quiet_fixtures with zero runtime dependency on examples/is-photo-curator/.
"""
import subprocess

try:
    from .video_fixtures import FPS, H, W, circle, rect
except ImportError:
    from video_fixtures import FPS, H, W, circle, rect

# Each transition occupies [start, end) on the player clock. The result then holds.
CASES = {
    'smile': (12, {'smile': [8.2, 8.9]},
              'After a long pause the sitter raises their eyebrows and smiles.'),
    'glance': (14, {'action': [1.5, 3.5], 'glance': [10.2, 10.8]},
               'A ball rolls past. Much later the two sitters look at each other.'),
    'neutral': (12, {'stable': [0, 12]},
                'The same portrait stays neutral throughout.'),
}


def progress(t, interval):
    start, end = interval
    return min(1, max(0, (t - start) / (end - start)))


def face(img, x, coat, smile=0, gaze=0):
    ink = '30263d'
    skin = 'f6bc8b'
    rect(img, x - 33, 116, 67, 40, coat)
    for side in (-1, 1):
        circle(img, x + side * 33, 141, 25, coat)
    circle(img, x, 71, 52, ink)
    for side in (-1, 1):
        circle(img, x + side * 45, 86, 9, skin)
    circle(img, x, 82, 46, skin)
    for side in (-1, 1):
        eye = x + side * 19
        rect(img, eye - 9, 65 - round(4 * smile), 19, 3, ink)
        circle(img, eye, 80, 10, 'fffdf3')
        pupil = eye + round(5 * gaze)
        circle(img, pupil, 80, 5, ink)
        circle(img, pupil - 1, 78, 1, 'ffffff')
        circle(img, x + side * 31, 94, 5, 'ee9774')
    width = 12 + round(7 * smile)
    for dx in range(-width, width + 1):
        y = 104 + round(smile * (5 - 12 * (dx / width) ** 2))
        rect(img, x + dx, y, 1, 4, ink)


def render(name, t):
    events = CASES[name][1]
    img = bytearray(bytes.fromhex('b6d8cb') * W * H)
    if name == 'glance':
        gaze = progress(t, events['glance'])
        face(img, 95, '216672', gaze=gaze)
        face(img, 225, 'bd5348', gaze=-gaze)
    else:
        smile = progress(t, events['smile']) if 'smile' in events else 0
        face(img, W // 2, '216672', smile=smile)
    rect(img, 0, 149, W, 31, 'ffe0ac')
    if 'action' in events:
        x = 20 + round((W - 40) * progress(t, events['action']))
        circle(img, x, 141, 19, '5b1e40')
        circle(img, x - 5, 135, 4, 'ffbaa0')
    return img


def encode(name, path):
    cmd = ['ffmpeg', '-v', 'error', '-n', '-f', 'rawvideo', '-pix_fmt', 'rgb24',
           '-s', f'{W}x{H}', '-r', str(FPS), '-i', 'pipe:0', '-an']
    if name != 'glance':
        cmd += ['-vf', 'crop=144:180']
    cmd += ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', '-bf', '0',
            '-g', '40', '-crf', '15', '-preset', 'veryfast', str(path)]
    with subprocess.Popen(cmd, stdin=subprocess.PIPE) as proc:
        with proc.stdin:
            for n in range(round(CASES[name][0] * FPS)):
                proc.stdin.write(render(name, n / FPS))
        if proc.wait():
            raise subprocess.CalledProcessError(proc.returncode, cmd)


def teaching_sheet(path):
    """Render the guide's nine synthetic stills without reading a media library."""
    samples = (
        ('neutral', (7.5, 8.55, 9.5)),
        ('smile', (7.5, 8.55, 9.5)),
        ('glance', (9.5, 10.5, 11.5)),
    )
    frames = b''.join(render(name, t) for name, times in samples for t in times)
    subprocess.run([
        'ffmpeg', '-nostdin', '-v', 'error', '-n', '-f', 'rawvideo', '-pix_fmt', 'rgb24',
        '-s', f'{W}x{H}', '-i', 'pipe:0', '-vf', 'tile=3x3:padding=4:color=white',
        '-frames:v', '1', '-threads', '1', str(path),
    ], input=frames, check=True)


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser(description=teaching_sheet.__doc__)
    parser.add_argument('output', help='A new .png for the side-by-side learning exercise')
    teaching_sheet(parser.parse_args().output)
