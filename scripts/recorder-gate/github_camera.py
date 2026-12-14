"""Check both GitHub lanes before signing. No key, network, or device needed."""
import os
from pathlib import Path
import re
import subprocess
import sys
import xml.etree.ElementTree as ET
import zipfile

PACKAGES = {'co.innosage.labs.airecorder.preview', 'co.innosage.labs.airecorder.github'}
ANDROID = '{http://schemas.android.com/apk/res/android}'
PROVIDER = 'co.innosage.recorderinterview.InterviewFileProvider'


def verify_manifest(root, package):
    if package not in PACKAGES or root.get('package') != package:
        raise ValueError('Wrong GitHub package')
    sdk = root.find('uses-sdk')
    if sdk is None or sdk.get(ANDROID + 'minSdkVersion') != '24':
        raise ValueError('Unexpected minimum Android SDK')
    permissions = {el.get(ANDROID + 'name') for el in root.findall('uses-permission')
                   if ANDROID + 'maxSdkVersion' not in el.attrib}
    if not {'android.permission.CAMERA', 'android.permission.RECORD_AUDIO'} <= permissions:
        raise ValueError('Missing CAMERA or RECORD_AUDIO permission')
    cameras = {el.get(ANDROID + 'name'): el.get(ANDROID + 'required')
               for el in root.findall('uses-feature')
               if el.get(ANDROID + 'name', '').startswith('android.hardware.camera')}
    if not cameras or 'android.hardware.camera' not in cameras or set(cameras.values()) != {'false'}:
        raise ValueError('Camera must be optional for audio-only users')
    providers = [el for el in root.findall('application/provider') if el.get(ANDROID + 'name') == PROVIDER]
    if (len(providers) != 1 or providers[0].get(ANDROID + 'exported') != 'false'
            or providers[0].get(ANDROID + 'grantUriPermissions') != 'true'
            or providers[0].get(ANDROID + 'authorities') != package + '.recorder.interview'):
        raise ValueError('Missing or unsafe camera file provider')


def verify_dex(apk, package):
    # R8 renames implementation classes. Check stable native bridge names and
    # the compiled runtime package guard, not the JS bundle shared by the stub.
    required = {'RecorderInterview', 'pauseCamera', 'openCamera', 'retrySave', 'leaveVideoMode', package}
    for name in apk.namelist():
        if re.fullmatch(r'classes[0-9]*\.dex', name):
            data = apk.read(name)
            required = {key for key in required if key.encode() + b'\x00' not in data}
    if required:
        raise ValueError('Missing native camera implementation: ' + ', '.join(sorted(required)))


def main(package, path):
    apk = Path(path).resolve(strict=True)
    sdk = Path(os.environ['ANDROID_HOME'])
    analyzer = sdk / 'cmdline-tools/latest/bin/apkanalyzer'
    manifest = subprocess.check_output([analyzer, 'manifest', 'print', apk], timeout=60)
    verify_manifest(ET.fromstring(manifest), package)
    with zipfile.ZipFile(apk) as archive:
        verify_dex(archive, package)
    print('GitHub Camera APK verified:', package)


if __name__ == '__main__':
    main(*sys.argv[1:])
