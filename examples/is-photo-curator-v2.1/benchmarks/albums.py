"""Versioned, generated inputs only. The same harness supplies both runtimes."""
import datetime
import hashlib
import json
import os
from pathlib import Path
import shutil
import sys

EXAMPLE = Path(__file__).resolve().parents[1]
sys.path.append(str(EXAMPLE / 'tests' / 'fixtures' / 'slices'))
import video_fixtures

SEED = 'park-388-v1'
LIVE = ('fresh-100', 'add-20', 'fresh-120')
SCALE = (0, 1, 15, 16, 17, 100, 120, 500, 1000)
CLIPS = {'short': 'portrait', 'long': 'queue', 'cut': 'cut', 'vfr': 'vfr'}
REUSE = ('reopen', 'browse', 'change-pick', 'export', 'edit', 'remove', 'reassess', 'reset')
RECOVERY = ('resume', 'partial', 'retry', 'cancel', 'stale', 'warm', 'cold', 'missing', 'repeated')
CASES = (tuple(f'fresh-{n}' for n in SCALE) + ('selection', 'corrupt', 'preview',
         'add-20', 'sound-off', 'sound-on') + tuple(CLIPS) + REUSE + RECOVERY)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def fingerprint(value):
    return digest(json.dumps(value, sort_keys=True, separators=(',', ':')).encode())


def name(n):
    return f'park-{n:04}.jpg'


def generate(bank, hero, cases):
    """Encode the small palette once, then vary EXIF and visible badge by burst."""
    bank.mkdir()
    if any(c in cases for c in ('preview', 'sound-off', 'sound-on')):
        hero.build_hero_fixture(bank / 'mixed')
    for case, clip in CLIPS.items():
        if case in cases:
            video_fixtures.encode(clip, bank / (clip + '.mp4'))
    if not set(cases) - set(CLIPS) - {'preview', 'sound-off', 'sound-on'}:
        return
    images = {}
    for index, canvas in enumerate((
        hero._draw_park_portrait(),
        hero._draw_park_portrait(blur=True),
        hero._draw_park_portrait(eyes='closed', smile='small'),
        hero._draw_park_portrait(two_people=True),
    )):
        for badge in range(4):
            color = tuple(hashlib.sha256(f'{SEED}-{badge}'.encode()).digest()[:3])
            canvas.rect(12, 12, 65, 55, color)
            temp = bank / 'template.jpg'
            hero._write_jpeg(temp, canvas, captured='2026:10:05 09:20:00')
            jpg = temp.read_bytes()
            images[index, badge] = jpg[4 + int.from_bytes(jpg[4:6], 'big'):]
            temp.unlink()
    size = max([120] + [n for n in SCALE if f'fresh-{n}' in cases])
    start = datetime.datetime(2026, 10, 5, 9, 20)
    for i in range(size):
        stamp = start + datetime.timedelta(seconds=(i // 4) * 30 + i % 4)
        taken = stamp.strftime('%Y:%m:%d %H:%M:%S')
        path = bank / name(i + 1)
        jpg = images[i % 4, (i // 4) % 4]
        path.write_bytes(b'\xff\xd8' + hero._build_exif_app1(taken) + jpg)
        hero._set_mtime(path, taken)
    hero._write_jpeg(bank / 'slight-smile.jpg', hero._draw_park_portrait(smile='small'),
                     captured='2026:10:05 09:20:03')
    (bank / 'no-exif.jpg').write_bytes(b'\xff\xd8' + images[3, 1])
    (bank / 'broken.jpg').write_bytes(b'invalid jpeg')


def fixture(bank, case):
    """Plan before deployment. Names in scope are unique source identities."""
    count = int(case[6:]) if case.startswith('fresh-') else 8
    if case == 'add-20':
        count = 120
    if case in RECOVERY:
        count = 17
    files = {name(i): bank / name(i) for i in range(1, count + 1)}
    before, seconds = {}, 0
    if case == 'selection':
        files.update({'copy.jpg': bank / name(1), 'no-exif.jpg': bank / 'no-exif.jpg',
                      'slight-smile.jpg': bank / 'slight-smile.jpg'})
    if case == 'corrupt':
        files['broken.jpg'] = bank / 'broken.jpg'
    if case in CLIPS:
        clip = CLIPS[case]
        seconds = video_fixtures.CASES[clip][0]
        files = {clip + '.mp4': bank / (clip + '.mp4')}
    if case in ('preview', 'sound-off', 'sound-on'):
        files = {p.name: p for p in sorted((bank / 'mixed').iterdir())}
    targets = set(files)
    if case == 'add-20':
        before = {name(i): files[name(i)] for i in range(1, 101)}
        targets -= before.keys()
    if case in REUSE:
        before = files.copy()
        targets = set()
        if case == 'edit':
            files[name(1)] = bank / name(6)
            targets.add(name(1))
        if case == 'remove':
            del files[name(8)]
        if case == 'reset':
            targets = set(files)
        if case == 'reassess':
            targets = {name(1), name(2), name(3)}
    mixed = case in ('sound-off', 'sound-on')
    if mixed:
        targets = {f for f in files if f.endswith(('.jpg', '.mp4'))}
    if case == 'preview':
        targets = set()
    def hashes(sources):
        return {k: digest(v.read_bytes()) for k, v in sources.items()}
    manifest = dict(seed=SEED, case=case, before=hashes(before), files=hashes(files),
                    targets=sorted(targets), seconds=seconds, mixed=mixed)
    return before, files, targets, dict(eligible=len(targets), seconds=seconds, mixed=mixed,
                                        fixture=fingerprint(manifest), seed=SEED)


def materialize(sources, root):
    for filename, path in sources.items():
        dest = root / filename
        shutil.copyfile(path, dest)
        # Stable fallback capture time, even on hosts with different time zones.
        os.utime(dest, (1791192600, 1791192600))
