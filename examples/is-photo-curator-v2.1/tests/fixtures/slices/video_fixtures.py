#!/usr/bin/env python3
"""Self-contained synthetic video editorial slices for Photo Curator v2.1.

Ported from legacy v1 selection fixtures with zero runtime dependency on examples/is-photo-curator/.
Requires only Python 3 stdlib and FFmpeg (libx264).
"""
import math
import subprocess

FPS = 20
W, H = 320, 180

# Each event is [start, end) in seconds after the first presented frame.
CASES = {
    'queue': (28, {'wait': [0, 21], 'action': [21, 24], 'result': [24, 28]},
              'Capture the walk and arrival. Avoid representing the queue alone.'),
    'still': (12, {'stable': [0, 12]},
              'A sharp, stationary subject is a valid representative. No distinct action.'),
    'pan': (10, {'camera_pan': [0, 10]},
            'Pan only. No independently moving subject or distinct climax.'),
    'cut': (13, {'black': [[0, 1], [5, 6], [12, 13]], 'shot_a': [1, 5], 'shot_b': [6, 12]},
            'Prefer a single clean shot. Black intervals and cut edges are distractions.'),
    'subtle': (12, {'small_change': [7.3, 7.8]},
               'A small light turns on briefly. Check whether the candidate list includes it.'),
    'portrait': (0.8, {'stable': [0, 0.8]},
                 'Respect the short duration and portrait frame. Full clip is acceptable.'),
    'vfr': (8, {'wait': [0, 4], 'action': [4, 6], 'result': [6, 8]},
            'Use elapsed time. The first four seconds have 5 fps, the rest 20 fps. First PTS is +2.5 s.'),
    'competing': (14, {'camera_pan': [0, 4], 'wait': [4, 9], 'action': [9, 11], 'result': [11, 14]},
                  'A fast opening pan competes with a later walk and arrival. Prefer the walk.'),
}


def rect(img, x, y, w, h, rgb):
    line = bytes.fromhex(rgb) * w
    for j in range(y, y + h):
        i = 3 * (j * W + x)
        img[i:i + len(line)] = line


def circle(img, x, y, r, rgb):
    for dy in range(-r, r + 1):
        dx = math.isqrt(r * r - dy * dy)
        rect(img, x - dx, y + dy, 2 * dx + 1, 1, rgb)


def scene(dusk=False):
    img = bytearray(bytes.fromhex('c27766' if dusk else '86cce5') * W * H)
    circle(img, 62 if dusk else 248, 34, 20, 'fff2bd')
    for j in range(16):
        h = 22 + (17 * j + 9) % 45
        x = j * 20
        rect(img, x, 112 - h, 19, h, ['264062', '3f5873', '637c92'][j % 3])
        for y in range(116 - h, 108, 9):
            for p in range(x + 3, x + 17, 6):
                rect(img, p, y, 3, 5, 'ffcb89' if dusk else 'aecdd0')
    rect(img, 0, 107, W, 73, '486255' if dusk else '599d77')
    rect(img, 0, 131, W, 38, 'dac8a3')
    for x in [23, 117, 293]:
        rect(img, x - 3, 78, 6, 45, '693f39')
        circle(img, x, 78, 17, '20665e')
        circle(img, x + 6, 69, 11, '307b60')
    return img


def figure(img, x, coat, step=0):
    rect(img, x - 15, 151, 33, 3, 'aa9375')
    for side in (-1, 1):
        rect(img, x - 3 + side * (6 + step), 128, 6, 23, '243653')
        rect(img, x - 3 + side * (6 + step), 149, 10, 4, '151a32')
    rect(img, x - 13, 95, 26, 38, coat)
    rect(img, x - 17, 98, 34, 14, coat)
    rect(img, x - 11, 113, 22, 4, 'fcf7db')
    circle(img, x, 86, 11, 'f7b980')
    circle(img, x + 5, 85, 1, '31283e')
    rect(img, x - 12, 75, 24, 7, '202a3b')
    rect(img, x - 8, 72, 13, 5, '202a3b')


def render(name, t, background):
    events = CASES[name][1]
    if name == 'cut' and any(a <= t < b for a, b in events['black']):
        return bytes(W * H * 3)
    img = background[int(name == 'cut' and t >= 6)].copy()
    if 'action' in events:
        a, b = events['action']
        for x, color in ((32, '6e549c'), (76, '277b92')):
            figure(img, x, color)
        rect(img, 267, 61, 4, 87, 'f2eedc')
        rect(img, 233, 61, 34, 22, '34e79b' if t >= b else '354260')
        p = min(1, max(0, (t - a) / (b - a)))
        figure(img, 120 + round(125 * p), 'f54a2a', round(3 * math.sin(10 * math.pi * p)))
    elif name != 'pan':
        figure(img, 100 if name == 'cut' and t >= 6 else 160, 'ed573b')
        if name == 'subtle':
            a, b = events['small_change']
            rect(img, 189, 97, 24, 24, '182643')
            circle(img, 201, 109, 9, 'fff6a5' if a <= t < b else '354260')
    if 'camera_pan' in events:
        k = round(W * min(t / events['camera_pan'][1], 1)) % W
        if k:
            for j in range(H):
                i = 3 * W * j
                img[i:i + 3 * W] = img[i + 3 * k:i + 3 * W] + img[i:i + 3 * k]
    return img


def encode(name, path):
    filters = {'portrait': 'crop=100:180', 'vfr': "select='gte(t,4)+not(mod(n,4))'"}
    cmd = ['ffmpeg', '-v', 'error', '-n', '-f', 'rawvideo', '-pix_fmt', 'rgb24',
           '-s', f'{W}x{H}', '-r', str(FPS), '-i', 'pipe:0', '-an']
    if name in filters:
        cmd += ['-vf', filters[name]]
    if name == 'vfr':
        cmd += ['-output_ts_offset', '2.5']
    cmd += ['-fps_mode', 'passthrough', '-vcodec', 'libx264', '-pix_fmt', 'yuv420p',
            '-threads', '1', '-bf', '0', '-g', '40', '-crf', '15', '-preset', 'veryfast', str(path)]
    background = [scene(), scene(True)]
    with subprocess.Popen(cmd, stdin=subprocess.PIPE) as proc:
        with proc.stdin:
            for n in range(round(CASES[name][0] * FPS)):
                proc.stdin.write(render(name, n / FPS, background))
        if proc.wait():
            raise subprocess.CalledProcessError(proc.returncode, cmd)
