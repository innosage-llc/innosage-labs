"""Check the delivered APK and synthetic movie on the host. Does not start Android or any service."""
import hashlib
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import zipfile

tools = Path(os.environ["ANDROID_HOME"]) / "build-tools" / "36.0.0"
apk = Path(sys.argv[1])
subprocess.run([tools / "apksigner", "verify", apk], check=True)
subprocess.run([tools / "zipalign", "-c", "4", apk], check=True)
badging = subprocess.check_output([tools / "aapt", "dump", "badging", apk], text=True)
assert "package: name='co.innosage.labs.airecorder.mcpdemo'" in badging
assert "application-debuggable" in badging
assert "sdkVersion:'29'" in badging and "targetSdkVersion:'36'" in badging
assert [x for x in badging.splitlines() if x.startswith("uses-permission")] == [
    "uses-permission: name='android.permission.INTERNET'"
]
tree = subprocess.check_output([tools / "aapt", "dump", "xmltree", apk, "AndroidManifest.xml"], text=True)
for attr in ["allowBackup", "usesCleartextTraffic"]:
    assert any(attr in line and line.endswith("0x0") for line in tree.splitlines())
with tempfile.TemporaryDirectory() as d, zipfile.ZipFile(apk) as z:
    assert z.testzip() is None
    assert {n for n in z.namelist() if not n.startswith("META-INF/")} == {
        "AndroidManifest.xml", "classes.dex", "resources.arsc", "assets/demo.srt", "assets/demo.mp4"
    }
    assert z.read("assets/demo.srt") == (Path(__file__).parent / "fixture/demo.srt").read_bytes()
    assert z.getinfo("assets/demo.mp4").compress_type == zipfile.ZIP_STORED
    movie = z.extract("assets/demo.mp4", d)
    fields = subprocess.check_output(["ffprobe", "-v", "error", "-show_entries", "packet=pts,flags",
                                      "-of", "csv=p=0", movie], text=True).splitlines()
    assert len(fields) == 90
    for i, row in enumerate(fields):
        pts, flags = row.split(",")
        assert int(pts) == i * 100 and "K" in flags
    # Check actual decoded RGB, not a duration or fixture-name assertion.
    proc = subprocess.Popen(["ffmpeg", "-loglevel", "error", "-threads", "1", "-i", movie, "-pix_fmt",
                             "rgb24", "-f", "rawvideo", "-"], stdout=subprocess.PIPE)
    with proc:
        for i in range(90):
            pixels = proc.stdout.read(640 * 400 * 3)
            assert len(pixels) == 640 * 400 * 3
            if 45 <= i < 75:
                assert not any(pixels)
            else:
                assert any(pixels)
            if i in (15, 25):
                green = sum(pixels[(144 * 640 + x) * 3] < 40 and
                            pixels[(144 * 640 + x) * 3 + 1] > 75 for x in (46, 340))
                assert green == (i == 25)
            if i == 35:
                assert any(pixels[a] > 115 and pixels[a + 1] < 90
                           for a in range(305 * 640 * 3, 362 * 640 * 3, 3))
        assert proc.stdout.read(1) == b""
        assert proc.wait() == 0
print("PASS: debug-only APK, Internet only, signed and aligned, 90 frames, 30 all-black frames")
print(hashlib.sha256(apk.read_bytes()).hexdigest(), apk.stat().st_size, apk.name)
