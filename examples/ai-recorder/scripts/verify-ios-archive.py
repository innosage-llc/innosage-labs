"""Check the finished Recorder device archive before a TestFlight upload."""
import hashlib
import os
import plistlib
import re
import subprocess
import sys
from pathlib import Path


CAMPLUS_SHA256 = "e6af4d4c444f3dab01d991bb9b7d5af98eb979e329f6c8880a19d5553561ed25"


# Check the actual shipped iPhone bundle in addition to source-level tests.
# These markers are necessary evidence only. They do not prove a live handoff.
PRO_RECOVERY_MARKERS = (
    b"Check status", b"Audio received", b"Upload on hold", b"Accepted for transcription",
    b"Save transcript", b"recovery_unavailable", b"RESULT_READY", b"transferStarted",
)


def verify_internal_recovery(bundle):
    if any(marker not in bundle for marker in PRO_RECOVERY_MARKERS):
        raise ValueError("internal TestFlight bundle lacks Staging Pro status or recovery controls")


def verify_private_route(info, bundle, executable):
    expected=os.environ.get("RECORDER_IOS_PRIVATE_PRO_ORIGIN")
    epoch=os.environ.get("RECORDER_IOS_PRIVATE_PRO_EPOCH")
    if expected is None and epoch is None and not any(
            k in info for k in ("RecorderPrivateProOrigin","RecorderPrivateProEpoch")):
        return
    if (info.get("RecorderInternalTestFlight") is not True or
            not re.fullmatch(r"https://[a-z0-9][a-z0-9-]{0,61}[a-z0-9]\.[a-z0-9][a-z0-9-]{0,61}[a-z0-9]\.ts\.net:[1-9][0-9]{3,4}",expected or "") or
            not 1024<=int(expected.rsplit(":",1)[1])<=65535 or
            not re.fullmatch(r"[1-9][0-9]{9}",epoch or "") or int(epoch)<1700000000 or
            info.get("RecorderPrivateProOrigin")!=expected or type(info.get("RecorderPrivateProEpoch")) is not int or
            info["RecorderPrivateProEpoch"]!=int(epoch) or b"privateProConfiguration" not in executable or
            any(marker not in bundle for marker in (b"privateProConfiguration",b"/ready/recorder-pro",
                        b"privateEpoch",b"Service cleanup pending",b"Service copy removed",b"Send new clip"))):
        raise ValueError("private Staging identity or iPhone recovery controls differ from review")


def read_plist(path):
    with path.open("rb") as stream:
        return plistlib.load(stream)


def uuids(path):
    output = subprocess.check_output(["xcrun", "dwarfdump", "--uuid", str(path)], text=True)
    return set(re.findall(r"^UUID: ([0-9A-Fa-f-]{36}) \(([^)]+)\)", output, re.MULTILINE))


def verify(archive):
    info = read_plist(archive / "Info.plist")["ApplicationProperties"]
    app = archive / "Products" / info["ApplicationPath"]
    app_info = read_plist(app / "Info.plist")
    if app_info["CFBundleIdentifier"] != "co.innosage.labs.airecorder":
        raise ValueError("expected a Recorder app archive")
    errors = []
    if app_info.get("ITSAppUsesNonExemptEncryption") is not False:
        errors.append("missing or incorrect boolean export declaration")
    verify_private_route(app_info,(app / "main.jsbundle").read_bytes(),
                         (app / app_info["CFBundleExecutable"]).read_bytes())
    if app_info.get("RecorderInternalTestFlight") is True:
        if not all(app_info.get(key) for key in ("NSCameraUsageDescription", "NSMicrophoneUsageDescription")):
            errors.append("internal TestFlight archive lacks capture permission copy")
        # Inspect the shipped Hermes bundle. A generic adapter can accidentally
        # shadow the iOS-specific one even when native autolinking succeeds.
        bundle = (app / "main.jsbundle").read_bytes()
        verify_internal_recovery(bundle)
        if not all(key in bundle for key in (b"RecorderInterview", b"cameraBlocked", b"Add camera")):
            errors.append("internal TestFlight bundle lacks the Record camera entry")
        if b"InterviewController" not in (app / app_info["CFBundleExecutable"]).read_bytes():
            errors.append("internal TestFlight executable lacks the native camera")
        model = app / "campplus.onnx"
        if app_info.get("RecorderVoiceEnvironment") != "production":
            errors.append("internal TestFlight archive does not enable Recorder Voice Matching")
        if not model.is_file() or hashlib.sha256(model.read_bytes()).hexdigest() != CAMPLUS_SHA256:
            errors.append("internal TestFlight archive is missing the pinned Recorder voice model")
    for bundle in [app, *sorted((app / "Frameworks").glob("*.framework"))]:
        name = read_plist(bundle / "Info.plist")["CFBundleExecutable"]
        binary = uuids(bundle / name)
        dwarf = archive / "dSYMs" / (bundle.name + ".dSYM") / "Contents/Resources/DWARF" / name
        if not binary or not dwarf.is_file() or not binary.issubset(uuids(dwarf)):
            errors.append(f"missing or mismatched device symbols for {name}")
    if errors:
        raise ValueError("\n".join(errors))
    subprocess.run(["codesign", "--verify", "--deep", "--strict", str(app)], check=True)
    print(f"Verified export declaration, signature and device dSYMs for build {app_info['CFBundleVersion']}")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("Usage: python3 scripts/verify-ios-archive.py PATH.xcarchive")
    try:
        verify(Path(sys.argv[1]))
    except (KeyError, ValueError, OSError, subprocess.CalledProcessError) as exc:
        sys.exit(str(exc))
