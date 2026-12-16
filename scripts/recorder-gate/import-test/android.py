"""Drive the built Release app on the dedicated local startup-gate emulator."""
import hashlib
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import time
import xml.etree.ElementTree as ET
import zipfile

sys.dont_write_bytecode = True
from movie_audio import verify_movies

serial, app, out, apk = sys.argv[1:]
app, out, apk = map(Path, (app, out, apk))
here = Path(__file__).resolve().parent
package = 'co.innosage.labs.airecorder'

def run(args):
    return subprocess.check_output([str(v) for v in args], timeout=60)

def adb(*args):
    return run(['adb', '-s', serial, *args]).decode().strip()

if not __debug__:
    raise RuntimeError('Library checks require Python assertions')
assert re.fullmatch(r'emulator-[0-9]+', serial)
assert adb('emu', 'avd', 'name').splitlines()[0].startswith('labs85-')
assert adb('shell','getprop','ro.kernel.qemu') == '1'
work = out / 'import-fixture'
work.mkdir()
sdk = Path(os.environ['ANDROID_HOME'])
tools = sdk / 'build-tools/36.0.0'
jar = sdk / 'platforms/android-35/android.jar'
classes = work / 'classes'
classes.mkdir()
run(['javac', '--release', '8', '-cp', jar, '-d', classes, here / 'StorageFixture.java'])
run([tools / 'd8', '--min-api', '28', '--lib', jar, '--output', work, *classes.rglob('*.class')])
unsigned = work / 'unsigned.apk'
run([tools / 'aapt', 'package', '-M', here / 'AndroidManifest.xml', '-I', jar, '-F', unsigned])
with zipfile.ZipFile(unsigned, 'a') as bundle:
    bundle.write(work / 'classes.dex', 'classes.dex')
aligned, helper = work / 'aligned.apk', work / 'fixture.apk'
run([tools / 'zipalign','4',unsigned,aligned])
# The emulator gate uses the example's generated local debug identity for its Release build.
run([tools / 'apksigner','sign','--ks',app/'android/app/debug.keystore','--ks-pass','pass:android','--out',helper,aligned])
def signer(path):
    return re.search(rb'certificate SHA-256 digest: (\w+)', run([tools/'apksigner','verify','--print-certs',path]))[1]
assert signer(apk) == signer(helper)


def storage(mode):
    response = adb('shell','am','instrument','-w','-e','mode',mode,'co.innosage.labs.importfixture/.StorageFixture')
    assert 'INSTRUMENTATION_CODE: -1' in response, response
    return dict(re.findall(r'INSTRUMENTATION_RESULT: (\w+)=(.*)',response))

def nodes():
    adb('shell','uiautomator','dump','--compressed',dump_path)
    return list(ET.fromstring(adb('shell','cat',dump_path)).iter('node'))

def find(label, prefix=False):
    deadline = time.monotonic() + 12
    while time.monotonic() < deadline:
        current = nodes()
        for node in current:
            for value in (node.get('text',''), node.get('content-desc','')):
                if value == label or (prefix and value.startswith(label)):
                    return node
    raise RuntimeError('Missing ' + label + ': ' + str([(v.get('text'), v.get('content-desc')) for v in current][-40:]))

def tap(label, prefix=False, repeat=False):
    node = find(label, prefix)
    a,b,c,d = map(int,re.findall(r'\d+',node.get('bounds')))
    point = str((a+c)//2) + ' ' + str((b+d)//2)
    command = 'input tap ' + point
    adb('shell',command + ('; ' + command if repeat else ''))

def require_offline():
    # Airplane mode alone can leave Wi-Fi connected. Fail closed if Android
    # reports a default network or the emulator format is unrecognized.
    deadline = time.monotonic() + 8
    while time.monotonic() < deadline:
        if re.search(r'(?m)^Active default network: none$', adb('shell', 'dumpsys', 'connectivity')):
            return
        time.sleep(0.2)
    raise RuntimeError('No proof that the emulator is offline')


def launch():
    adb('shell','am','start','-W','-n',package+'/.MainActivity')
    tap('Library')

def select(filename, action='Import files'):
    tap(action)
    # DocumentsUI initially shows Recent. Downloads also covers a retained picker location.
    current = nodes()
    if not any(n.get('text') == filename for n in current):
        tap('Show roots')
        tap('Downloads')
        current = nodes()
    # The grid can show a movie preview while its selectable filename is offscreen.
    if any(n.get('content-desc') == 'List view' for n in current):
        tap('List view')
    tap(filename)
    # Some DocumentsUI versions ask to confirm the selected file.
    if any(n.get('text') == '1 selected' for n in nodes()):
        tap('Select')

label, forged = 'Labs146Tone.m4a', 'Labs146Forged.m4a'
valid = app / 'scripts/fixtures/recorder-test-tone.m4a'
fixtures = [(valid, label), (out/'bad.m4a', 'Labs146Bad.m4a'), (out/'forged.m4a', forged),
            (out/'damaged.m4a', 'Labs146Damaged.m4a'),
            (app/'test-fixtures/subtitles/three-tones.mov', 'Labs146Movie.mov'),
            (app/'test-fixtures/subtitles/fragmented-short-header.mp4', 'Labs146Clip.mp4')]
subtitles = app / 'test-fixtures/subtitles'
edits = [(subtitles/'recorder-priming.mp4', 'Labs146Apple.mp4'),
         (subtitles/'packet-head.mp4', 'Labs146Head.mp4'),
         (subtitles/'packet-tail.mp4', 'Labs146Tail.mp4')]
fixture_package = 'co.innosage.labs.importfixture'
assert not adb('shell', 'pm', 'list', 'packages', fixture_package), 'use a fresh gate emulator'
downloads = adb('shell', 'ls', '-1', '/sdcard/Download').splitlines()
assert not any(name in downloads for _, name in fixtures + edits), 'fixture name already in use'
dump_path = '/sdcard/labs85-import-' + os.urandom(8).hex() + '.xml'
original = adb('shell', 'settings', 'get', 'global', 'airplane_mode_on')
assert original in ('0', '1')
created = []


def stage(file, name):
    path = '/sdcard/Download/' + name
    created.append(path)
    adb('push', file, path)
    adb('shell', 'am', 'broadcast', '-a', 'android.intent.action.MEDIA_SCANNER_SCAN_FILE', '-d', 'file://' + path)


def terminate(signum, frame):
    # Node sends SIGTERM on the normal observer deadline. Unwind both cleanup blocks.
    raise SystemExit(128 + signum)


signal.signal(signal.SIGTERM, terminate)
try:
    adb('install', helper)
    before = storage('inspect')
    assert before.get('count') == '0', before
    for file, name in fixtures:
        stage(file, name)
    # Only the emulator's networking is disabled.
    adb('shell','cmd','connectivity','airplane-mode','enable')
    assert adb('shell','settings','get','global','airplane_mode_on') == '1'
    require_offline()
    launch()
    assert not any(n.get('content-desc') == 'Import files' for n in nodes())
    tap('Add recordings',repeat=True)
    assert any('documentsui' in n.get('package','') for n in nodes())
    adb('shell','input','keyevent','4')
    find('Add recordings')
    assert not any('Import cancelled' in n.get('text','') for n in nodes())
    select('Labs146Bad.m4a', 'Add recordings')
    find('Choose a playable audio-only M4A file.')
    select(forged, 'Add recordings')
    find('Choose a playable audio-only M4A file.')
    select('Labs146Damaged.m4a', 'Add recordings')
    find('Choose a playable audio-only M4A file.')
    assert storage('inspect').get('count') == '0'
    # A sentinel occupies the empty recordings path until the simulated write failure.
    storage('block')
    try:
        launch()
        select(label, 'Add recordings')
        find('Could not import the audio. Check available storage and try again.')
    finally:
        storage('unblock')
    assert storage('inspect').get('count') == '0'
    launch()
    select(label, 'Add recordings')
    find(label,True)
    find('Import files')
    (out/'library-android.png').write_bytes(run(['adb','-s',serial,'exec-out','screencap','-p']))
    first = storage('inspect')
    expected = hashlib.sha256(valid.read_bytes()).hexdigest()
    assert first.get('count') == '2' and first.get('digest') == expected and re.fullmatch(r'Import-.+\.m4a',first['id']),first
    adb('shell', 'am', 'force-stop', package)
    assert not adb('shell', 'pidof ' + package + ' || true'), 'Recorder still running'
    require_offline()
    launch()
    tap(label,True)
    tap('Play '+label)
    # UIAutomator waits for idle. With the three-second fixture the accessible
    # elapsed value may have reached its end before a stable tree is returned.
    find('Elapsed 00:03')
    require_offline()
    assert storage('inspect') == first
    launch()
    for movie in ['Labs146Movie.mov', 'Labs146Clip.mp4']:
        select(movie)
        find(movie, True)
    videos = storage('inspect')
    assert videos['count'] == '8' and videos['digest'] == expected and videos['id'] == first['id'], videos
    assert json.loads(videos['Labs146Clip']) == {'offsetMs': 0, 'durationMs': 2021}
    # Add each edited movie to Recent just before selecting it. Keep the
    # original picker coverage, digest and file-count assertions above.
    require_offline()
    launch()
    for file, name in edits:
        stage(file, name)
        select(name)
        find(name, True)
    require_offline()
    final = storage('movieProof')
    assert final['count'] == '17' and all(final[k] == videos[k] for k in ('id', 'digest', 'Labs146Movie', 'Labs146Clip'))
    proof = verify_movies(final, subtitles)
    (out/'library-android.json').write_text(json.dumps({'id':first['id'],'sha256':expected,'airplaneMode':True,
        'movieProof':proof,
        'noDefaultNetwork':True,'coldLaunch':True,
        'cases':['cancel','repeat','malformed','forged','damaged','save-failure','retry','offline-playback', 'mov', 'mp4',
                 'movie-clock', 'apple-priming', 'hidden-head', 'hidden-tail']}))
finally:
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    try:
        adb('shell', 'cmd', 'connectivity', 'airplane-mode', 'enable' if original == '1' else 'disable')
        assert adb('shell', 'settings', 'get', 'global', 'airplane_mode_on') == original
    finally:
        try:
            adb('shell', 'rm', '-f', dump_path, *created)
        finally:
            if adb('shell', 'pm', 'list', 'packages', fixture_package):
                assert 'Success' in adb('uninstall', fixture_package)
