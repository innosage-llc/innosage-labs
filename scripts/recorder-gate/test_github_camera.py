"""Offline post-package guard fixtures. The actual release build checks real APKs."""
import io
import unittest
import xml.etree.ElementTree as ET
import zipfile

from github_camera import PACKAGES, verify_dex, verify_manifest


def manifest(package):
    return f'''<manifest package="{package}" xmlns:android="http://schemas.android.com/apk/res/android">
        <uses-sdk android:minSdkVersion="24"/>
        <uses-permission android:name="android.permission.RECORD_AUDIO"/>
        <uses-permission android:name="android.permission.CAMERA"/>
        <uses-feature android:name="android.hardware.camera" android:required="false"/>
        <application><provider android:name="co.innosage.recorderinterview.InterviewFileProvider"
            android:authorities="{package}.recorder.interview" android:exported="false"
            android:grantUriPermissions="true"/></application>
    </manifest>'''


class GitHubCameraTest(unittest.TestCase):
    def test_both_packages_require_camera_without_requiring_camera_hardware(self):
        for package in PACKAGES:
            source = manifest(package)
            verify_manifest(ET.fromstring(source), package)
            for original, bad in [('CAMERA', 'OTHER'), ('RECORD_AUDIO', 'OTHER'),
                                  ('required="false"', 'required="true"'),
                                  ('exported="false"', 'exported="true"'),
                                  ('grantUriPermissions="true"', 'grantUriPermissions="false"'),
                                  ('.recorder.interview', '.elsewhere'), ('"24"', '"29"')]:
                with self.subTest(package=package, bad=bad), self.assertRaises(ValueError):
                    verify_manifest(ET.fromstring(source.replace(original, bad)), package)
            with self.assertRaises(ValueError):
                verify_manifest(ET.fromstring(source), 'co.innosage.labs.airecorder')

    def test_native_bridge_not_js_or_the_disabled_module(self):
        for package in PACKAGES:
            with zipfile.ZipFile(io.BytesIO(), 'w') as apk:
                apk.writestr('classes.dex', b'RecorderInterview\x00')
                methods = b'pauseCamera\x00openCamera\x00retrySave\x00leaveVideoMode\x00'
                apk.writestr('assets/index.android.bundle', methods + package.encode() + b'\x00')
                with self.assertRaises(ValueError):
                    verify_dex(apk, package)
                apk.writestr('classes2.dex', methods + package.encode() + b'\x00')
                verify_dex(apk, package)
                with self.assertRaises(ValueError):
                    verify_dex(apk, next(other for other in PACKAGES if other != package))
