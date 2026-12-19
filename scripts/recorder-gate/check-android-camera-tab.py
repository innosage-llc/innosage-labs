"""Exercise six warm tab returns on a disposable Android emulator. No camera use.
Usage: python check-android-camera-tab.py emulator-SERIAL CAMERA_PACKAGE NEW_DIR
Requires adb on PATH and opencv-python-headless. Leaves recordings on the host.
"""
import os
from pathlib import Path
import re
import shlex
import subprocess as sp
import sys
import time
import xml.etree.ElementTree as ET

serial, package, output = sys.argv[1:]
assert re.fullmatch(r'emulator-\d+', serial), 'Use a disposable emulator, not a phone'
assert re.fullmatch(r'co\.innosage\.labs\.airecorder\.(github|preview|cameraverify)', package)
def adb(*args):
    return sp.check_output(['adb', '-s', serial, *args])

assert adb('shell', 'getprop', 'ro.kernel.qemu').strip() == b'1'
assert adb('shell', 'pm', 'path', package).startswith(b'package:')
out = Path(output)
out.mkdir()
remote = f'/data/local/tmp/camera-tab-{os.getpid()}'
component = adb('shell', 'cmd', 'package', 'resolve-activity', '--brief', package).decode().splitlines()[-1].strip()
assert component.startswith(package+'/')
def start():
    adb('shell', 'am', 'start', '-W', '-n', component)
start()
for _ in range(5):
    adb('shell', 'uiautomator', 'dump', remote+'.xml')
    root = ET.fromstring(adb('shell', 'cat', remote+'.xml'))
    if any('Add camera' in (n.get('text'), n.get('content-desc')) for n in root.iter('node')): break
    time.sleep(0.5)

def bounds(label):
    # On Compose, text is a child of the compact button semantic.
    nodes = [n for n in root.iter('node') if n.get('clickable') == 'true' and
             any(label in (v.get('text'), v.get('content-desc')) for v in n.iter('node'))]
    if label in ('Record', 'Library', 'Settings'):
        nodes = [n for n in root.iter('node') if n.get('content-desc') == label]
    assert len(nodes) == 1, f'Expected one clickable {label!r}'
    l,t,r,b = map(int, re.findall(r'\d+', nodes[0].get('bounds')))
    return (l, t, r-l, b-t)

def tap(box):
    x,y,w,h=box
    return f'input tap {x+w//2} {y+h//2}'

camera, shutter = bounds('Add camera'), bounds('Start recording')
tabs = {tab:tap(bounds(tab)) for tab in ['Record','Library','Settings']}
(out/'settled.png').write_bytes(adb('exec-out', 'screencap', '-p'))
density = int(re.findall(rb'\d+', adb('shell','wm','density'))[-1])/160
import cv2
height,width = cv2.imread(str(out/'settled.png')).shape[:2]
def dp(values): return tuple(round(v/density, 3) for v in values)
(out/'rects.log').write_text(f'CAMERA_TAB_RECTS screen={dp((0,0,width,height))} shutter={dp(shutter)} camera={dp(camera)}\n')
# Capture before launch; never wait for UI idle to take the first frame.
movie=remote+'.mp4'
adb('shell', 'am', 'force-stop', package)
adb('shell', 'input', 'keyevent', 'KEYCODE_HOME')
time.sleep(1)  # Exclude Android's closing task/window animation from the capture.
script = [f'screenrecord --bit-rate 15000000 {movie} >/dev/null 2>&1 & r=$!', 'sleep 1',
          f'am start -W -n {shlex.quote(component)} >/dev/null', 'sleep 2']
for other in ['Library','Settings']*3:
    script += [tabs[other], 'sleep 0.7', tabs['Record'], 'sleep 0.8']
script += ['kill -2 "$r"', 'wait "$r"']
try:
    adb('shell', '; '.join(script))
    adb('pull',movie,str(out/'entry.mp4'))
finally:
    adb('shell','rm','-f',movie,remote+'.xml')
sp.run([sys.executable, str(Path(__file__).with_name('check-camera-tab-frames.py')), str(out/'entry.mp4'),
        str(out/'settled.png'), str(out/'rects.log'), '--include-cold'], check=True)
