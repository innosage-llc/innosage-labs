#!/usr/bin/env python3
"""Build and exercise Photo Curator on owned, empty iPhone simulators only."""
import argparse
import contextlib
import hashlib
import json
import os
from pathlib import Path
import platform
import plistlib
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from uuid import UUID

IOS = Path(__file__).resolve().parent
ROOT = IOS.parent
BUNDLE = "org.example.curator.Weekend"
HELPER = Path.home() / ".local/bin/with-build-scratch"
BOOT_CHECK = ROOT.parents[1] / "scripts/ios_boot.py"
SIM = ["xcrun", "simctl"]
PROJECT = ["xcodebuild", "-project", IOS / "Weekend.xcodeproj", "-scheme", "Weekend"]
HOSTED_ORIGIN = "https://photo-curator-staging.innosage.co:8443"
HOSTED_CONTRACT_TESTS = frozenset(
    f"ContractTests/{name}()" for name in (
        "testHostedRedirectCannotForwardSecretOrMedia",
        "testHostedProofAndServiceContract",
        "testSyntheticHostedAccessStatusBudgetAndConsent",
        "testHosted503RetainsReviewAndReconcilesBeforeRetry",
        "testHosted503PreservesUnconfirmedEvidenceAndManualCancel",
        "testHostedDisconnectedAfterEvidencePostRequiresReconciliationAndFreshConsent",
    )
)


def hosted_setting(configured):
    # Command-line build setting overrides ambient configuration.
    return "PHOTO_CURATOR_HOSTED_ORIGIN=" + (HOSTED_ORIGIN if configured else "")


def check_hosted_plist(dd, configuration, configured):
    info = dd / "Build/Products" / f"{configuration}-iphonesimulator/Weekend.app/Info.plist"
    try:
        with info.open("rb") as file:
            value = plistlib.load(file)["PhotoCuratorHostedOrigin"]
    except (OSError, KeyError, plistlib.InvalidFileException) as error:
        raise GateError(f"{configuration} built app has no verified hosted configuration") from error
    if value != (HOSTED_ORIGIN if configured else ""):
        raise GateError(f"{configuration} built app hosted origin mismatch")


def hosted_contract_count(bundle):
    report = json.loads(run("xcrun", "xcresulttool", "get", "test-results", "tests", "--path", bundle))
    pending = report.get("testNodes") if isinstance(report, dict) else None
    if not isinstance(pending, list):
        raise GateError("Missing hosted contract test inventory")
    pending = list(pending)
    results = {}
    while pending:
        node = pending.pop()
        if not isinstance(node, dict):
            raise GateError("Malformed hosted contract test inventory")
        children = node.get("children", [])
        if not isinstance(children, list):
            raise GateError("Malformed hosted contract test inventory")
        pending.extend(children)
        identifier = node.get("nodeIdentifier")
        if node.get("nodeType") == "Test Case" and isinstance(identifier, str) and identifier in HOSTED_CONTRACT_TESTS:
            if identifier in results or node.get("result") != "Passed":
                raise GateError("Duplicate or non-passing named hosted contract test")
            results[identifier] = node["result"]
    if set(results) != HOSTED_CONTRACT_TESTS or len(results) != 6:
        raise GateError("Missing named hosted contract tests")
    return len(results)

SCREENS = ("01-review", "02-compare", "03-restored", "04-export", "05-analysis", "06-event",
           "07-similar", "08-videos", "09-player", "10-sound", "11-feedback", "12-library",
           "13-setup", "14-host", "15-consent", "16-return")


class GateError(Exception):
    pass


def run(*command, timeout=240):
    result = subprocess.run(command, cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                            text=True, timeout=timeout)
    if result.returncode:
        # Keep local paths, device IDs, prompts, QR contents and credentials out of evidence.
        for line in result.stdout.splitlines():
            if line.startswith("xcodebuild: error:"):
                print(re.sub(r"/[^ ]+", "[local]", line)[:200], flush=True)
            match = re.search(r"(\w+\.swift:\d+(?::\d+)?: error: [^/]+)", line)
            if match and "http" not in line and len(match[1]) < 260:
                print(match[1], flush=True)
            elif "Test Case " in line and "failed" in line:
                print(line.split("Test Case ")[-1][:110], flush=True)
        raise GateError(f"{Path(command[0]).name} failed ({result.returncode})")
    return result.stdout.strip()


def provision(size, scratch):
    if min(shutil.disk_usage(p).free for p in (Path.home(), scratch)) < 40 * 1024 ** 3:
        raise GateError("40 GiB free space required before provisioning")
    runtimes = json.loads(run(*SIM, "list", "runtimes", "-j"))["runtimes"]
    runtime = max((r for r in runtimes if r["isAvailable"] and ".iOS-" in r["identifier"]
                   and int(r["version"].split(".")[0]) >= 18),
                  key=lambda r: tuple(map(int, r["version"].split("."))))
    types = [d["identifier"] for d in runtime["supportedDeviceTypes"]]
    choices = ("iPhone-SE-3rd-generation", "iPhone-13-mini", "iPhone-16e") if size == "compact" else (
        "iPhone-16-Pro-Max", "iPhone-15-Pro-Max", "iPhone-17-Pro-Max")
    phone = next(t for suffix in choices for t in types if t.endswith("." + suffix))
    create = [HELPER, "create-ios"] if os.environ.get("BUILD_SCRATCH_ID") else [*SIM, "create"]
    return str(UUID(run(*create, "Weekend-" + size, phone, runtime["identifier"]))).upper()


def retire(udid):
    def state():
        inventory = json.loads(run(*SIM, "list", "devices", "-j", timeout=30))["devices"]
        states = [row["state"] for group in inventory.values() for row in group if row["udid"].upper() == udid]
        if len(states) != 1 or not states[0]:
            raise GateError("owned simulator state could not be verified")
        return states[0]

    if state() != "Shutdown":
        run(*SIM, "shutdown", udid, timeout=30)
        if state() != "Shutdown":
            raise GateError("owned simulator shutdown could not be verified")
    if os.environ.get("BUILD_SCRATCH_ID"):
        return "shutdown verified, deletion by scratch lease"
    run(*SIM, "delete", udid, timeout=30)
    return "deleted"


def reason(error):
    return str(error) if isinstance(error, GateError) else type(error).__name__


@contextlib.contextmanager
def simulator(size, scratch, results, job):
    """A single replacement budget covers both sizes and all processes in the job."""
    for attempt in (1, 2):
        udid = provision(size, scratch)
        record = results / f"boot-{attempt}.json"
        started = time.monotonic()
        boot = dict(udid=udid, since=time.time(), checks=[], cleanup="pending")
        primary = None

        def check(step, *flags):
            health = json.loads(run(sys.executable, "-IB", BOOT_CHECK, udid, str(boot["since"]),
                                    "--elapsed", str(time.monotonic() - started), *flags, timeout=70))
            boot["checks"].append(dict(step=step, **health))
            record.write_text(json.dumps(boot, indent=2))
            if health["status"] == "crash":
                return False
            if health["status"] != "ready":
                raise GateError(f"Gate {size} simulator unresponsive at {step}")
            return True

        def reuse(step):
            if not check(step):
                raise GateError(f"Gate {size} PosterBoard crash at {step}, stopping")

        try:
            record.write_text(json.dumps(boot, indent=2))
            print(f"Gate {size} simulator boot {attempt}", flush=True)
            try:
                run(*SIM, "boot", udid, timeout=30)
                run(*SIM, "bootstatus", udid, timeout=180)
            except (GateError, OSError, subprocess.SubprocessError) as error:
                boot["bootError"] = reason(error)
                try:
                    ready = check("boot", "--reports-only")
                except Exception as probe:
                    raise GateError(f"Gate {size} boot failed ({reason(error)}), probe: {reason(probe)}") from error
                if ready:
                    raise
            else:
                ready = check("boot", "--settle")
            if not ready:
                detail = f" after boot failure ({boot['bootError']})" if "bootError" in boot else ""
                primary = GateError(f"Gate {size} PosterBoard crash on attempt {attempt}{detail}")
                try:
                    (job / ".ios-boot-replacement").touch(exist_ok=False, mode=0o600)
                except FileExistsError:
                    raise GateError(f"{primary}, job replacement already used") from primary
                print(f"{primary}, replacing simulator once", flush=True)
                continue
            yield udid, reuse
            reuse("complete")
            return
        except BaseException as error:
            primary = error
            raise
        finally:
            try:
                boot["cleanup"] = retire(udid)
            except Exception as error:
                boot["cleanup"] = f"shutdown or deletion failed ({reason(error)})"
                message = f"Gate {size} {boot['cleanup']}"
                if primary:
                    raise GateError(f"{reason(primary)}. {message}") from primary
                raise GateError(message) from error
            finally:
                record.write_text(json.dumps(boot, indent=2))


@contextlib.contextmanager
def service(provided, scratch, *, focus=False, controls=False):
    if provided:
        yield provided
        return
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    qr = scratch / "pair.json"
    command = [sys.executable, "-m", "backend.server", "--state", scratch / "state",
               "--host", "127.0.0.1", "--port", str(port), "--mode", "fixture", "--qr-file", qr]
    if focus:
        command = [sys.executable, "-m", "fixtures.focus_server", scratch]
        if controls:
            command.append("--controls")
    if os.environ.get("BUILD_SCRATCH_ID"):
        command = [HELPER, "join", os.environ["BUILD_SCRATCH_ID"], "--", *command]
    process = subprocess.Popen(
        command,
        cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        env={k: v for k, v in os.environ.items() if k in {"HOME", "PATH", "TMPDIR", "LANG"}})
    try:
        for _ in range(150):
            if process.poll() is not None:
                raise GateError("Fixture server failed to start")
            if qr.exists() and qr.stat().st_size > 0:
                yield qr
                return
            time.sleep(0.1)
        raise GateError("No pairing file appeared")
    finally:
        process.terminate()
        try:
            process.wait(timeout=8)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()


def stage_code(qr, folder, name="pair.json", *, scripted=False):
    if qr.is_symlink() or not qr.is_file() or qr.stat().st_mode & 0o077 or qr.stat().st_size > 4096:
        raise GateError("Use a private, regular pairing file")
    payload = qr.read_bytes()
    scan = json.loads(payload)
    expected = "live" if scripted else "fixture"
    if scan["mode"] != expected or not re.fullmatch(r"https://127\.0\.0\.1:\d{1,5}", scan["origin"]):
        raise GateError("Only an offline fixture on loopback can run in automation")
    (folder / name).write_bytes(payload)


def clean_screenshot(source, target):
    # ImageIO screen captures carry metadata both in stream tags and frame side data.
    ffmpeg = ["ffmpeg", "-nostdin", "-v", "error", "-i"]
    run(*ffmpeg, source, "-map_metadata", "-1", "-vf", "sidedata=mode=delete", "-frames:v", "1",
        "-c:v", "png", "-flags:v", "+bitexact", "-update", "1", "-n", target)
    decoded = ["-vf", "format=rgba", "-frames:v", "1", "-f", "hash", "-"]
    if run(*ffmpeg, source, *decoded) != run(*ffmpeg, target, *decoded):
        raise GateError("Screenshot pixels changed during metadata removal")
    data = target.read_bytes()
    if not data.startswith(b"\x89PNG\r\n\x1a\n"):
        raise GateError("Screenshot is not PNG")
    offset = 8
    allowed = {b"IHDR", b"IDAT", b"IEND", b"sRGB", b"gAMA", b"cHRM", b"pHYs"}
    while offset + 12 <= len(data):
        kind = data[offset + 4:offset + 8]
        if kind not in allowed:
            raise GateError("Unexpected screenshot metadata")
        offset += int.from_bytes(data[offset:offset + 4], "big") + 12
        if kind == b"IEND" and offset == len(data):
            return
    raise GateError("Invalid PNG boundaries")


def screenshots(bundle, scratch, evidence, screens=SCREENS):
    target = scratch / "attachments"
    run("xcrun", "xcresulttool", "export", "attachments", "--path", bundle, "--output-path", target)
    saved = set()
    for test in json.loads((target / "manifest.json").read_bytes()):
        for item in test["attachments"]:
            for screen in screens:
                if "Weekend-" + screen in item["suggestedHumanReadableName"]:
                    image = target / item["exportedFileName"]
                    if image.suffix.lower() not in (".png", ".jpg", ".jpeg", ".heic"):
                        continue
                    clean = scratch / (screen + ".png")
                    clean_screenshot(image, clean)
                    shutil.copyfile(clean, evidence / clean.name)
                    saved.add(screen)
    if saved != set(screens):
        raise GateError("Incomplete walkthrough screenshots")


def hosted_source():
    revision, tree = run("git", "rev-parse", "HEAD", "HEAD^{tree}").splitlines()
    return dict(revision=revision, tree=tree, dirty=bool(run("git", "status", "--porcelain")))


def check_hosted_share(shared, original):
    # UIKit chooses the standard JPEG suffix. The name, count, media type
    # and bytes still have to identify the single replacement exactly.
    if (not original.startswith(b"\xff\xd8\xff") or not isinstance(shared, list) or len(shared) != 1
            or not isinstance(shared[0], dict) or set(shared[0]) != {"file", "sha256"}
            or shared[0]["file"] not in ("a002.jpg", "a002.jpeg")):
        raise GateError("Share must contain only the corrected second fixture JPEG")
    if shared[0]["sha256"] != hashlib.sha256(original).hexdigest():
        raise GateError("Share must preserve the exact original fixture bytes")


def hosted_journey(scratch, evidence, fixture, suite, source, accessibility):
    sys.path.insert(0, str(ROOT))
    from fixtures.hosted import hosted

    folder = scratch / "hosted"
    folder.mkdir(mode=0o700)
    # Read the expected original from the generator's output, outside the
    # simulator sandbox, before the app opens its own copy.
    original = (scratch.parent / "media" / "IMG_0002.jpg").read_bytes()
    with hosted(folder, interrupt=True, unavailable_first=True) as (endpoint, counts, registry, workers):
        (fixture() / "hosted.json").write_text(json.dumps(endpoint))
        failure = fixture() / "attestation-failure-once"
        failure.touch()
        bundle, passed = suite("HostedReview", "-only-testing:WeekendJourney/JourneyTests/testHostedSelectionToShare")
        if failure.exists() or passed != 1 or counts != dict(unavailable=1, claims=1, creates=1, uploads=2, interrupted=1, simulatedCalls=1,
                                         deletes=1, revokes=1, replacements=1):
            raise GateError("Hosted review must reconcile without a duplicate charge")
        ledger = workers["a"].ledger
        with ledger.lock:
            if any(ledger.db.execute(f"SELECT count(*) FROM {table}").fetchone()[0]
                   for table in ("media", "jobs", "devices")):
                raise GateError("Hosted review was not erased")
        if registry.budget()["reservedOrSpentMicros"] != 10000:
            raise GateError("Missing simulated project settlement")
        receipt_path = fixture() / "hosted-share.json"
        shared = json.loads(receipt_path.read_bytes())
        if shared and isinstance(shared, list):
            (evidence / "share-check.json").write_text(json.dumps(dict(
                expected=hashlib.sha256(original).hexdigest(), actual=shared), indent=2) + "\n")
        check_hosted_share(shared, original)
        receipt_path.unlink()
        (fixture() / "hosted.json").unlink()
    screenshots(bundle, folder, evidence, ("28-photos", "28a-system-permission", "28b-grid", "28c-first-selection",
                                           "29-selection", "30-permission", "31-interruption",
                                           "32-result", "33-compare", "34-reopened", "35-share"))
    attachments = folder / "attachments"
    times, = [json.loads((attachments / item["exportedFileName"]).read_bytes())
              for test in json.loads((attachments / "manifest.json").read_bytes())
              for item in test["attachments"] if "HostedTiming" in item["suggestedHumanReadableName"]]
    if (set(times) != {"launchToReadyMs", "launchToResultMs", "approvalToResultMs", "recoveryMs"}
            or not all(type(t) is int and t > 0 for t in times.values())):
        raise GateError("Missing hosted timings")
    if source != hosted_source():
        raise GateError("Gate stopped. Hosted source changed during verification")
    receipt = dict(counts, unregisteredKeyRecovery="selection retained", firstRunPhotos="system permission", proof="simulator signature", **times, **source, maximumText=accessibility, provider="simulated", transport="pinned loopback TLS",
                   selection=2, personalKeys=0, share="visible system actions, no destination",
                   sharedFixtures=shared, serverData="erased")
    (evidence / "hosted.json").write_text(json.dumps(receipt, indent=2) + "\n")
    return passed


def tests(args, size, scratch, evidence, dd):
    scratch.mkdir()
    if not args.demo:
        evidence.mkdir()
    # Keep raw Xcode bundles and boot diagnostics separate from sanitized evidence.
    results = Path(tempfile.mkdtemp(prefix=size + "-", dir=args.private_results))
    job = Path(os.environ.get("BUILD_SCRATCH_DIR", args.evidence_dir))
    with simulator(size, scratch, results, job) as (udid, check):
        run(*SIM, "install", udid, dd / "Build/Products/Debug-iphonesimulator/Weekend.app")
        def fixture():
            # Xcode may move the data container during a test installation.
            return Path(run(*SIM, "get_app_container", udid, BUNDLE, "data")) / "Documents/WeekendFixture"

        def suite(name, *selectors):
            check(name)
            bundle = Path(results) / (name + ".xcresult")
            command = [*PROJECT, "-destination", f"platform=iOS Simulator,id={udid}",
                       "-derivedDataPath", dd, "-resultBundlePath", bundle, "-parallel-testing-enabled", "NO",
                       hosted_setting(args.hosted_configured), *selectors, "test-without-building"]
            try:
                run(*command, timeout=720)
            except GateError:
                if bundle.exists():
                    summary = json.loads(run("xcrun", "xcresulttool", "get", "test-results", "summary",
                                             "--path", bundle))
                    for failure in summary.get("testFailures", []):
                        msg = failure.get("failureText", "")
                        if re.fullmatch(r"[\w\s.'<>,:\-()\"]{1,260}", msg) and "challenge" not in msg:
                            print(msg, flush=True)
                raise
            summary = json.loads(run("xcrun", "xcresulttool", "get", "test-results", "summary", "--path", bundle))
            if (summary["passedTests"] < 1 or summary["failedTests"] or summary["skippedTests"]):
                raise GateError("Missing, failed or skipped tests")
            print(f"Gate {name} passed {summary['passedTests']} tests", flush=True)
            return bundle, summary["passedTests"]


        # Welcome is tested on a genuinely blank owned simulator: no fixture files,
        # loopback service, permissions or paired credentials yet. No claim is sent.
        welcome = 0
        if not args.demo and not args.unit_only:
            selector = ("testHostedWelcomeConfigured" if args.hosted_configured
                        else "testHostedWelcomeUnconfigured")
            _, welcome = suite("HostedWelcome", "-only-testing:WeekendJourney/JourneyTests/" + selector)
            if welcome != 1:
                raise GateError("Expected exactly one hosted welcome UI test")
        if args.welcome_only:
            counts = {"unitTests": 0, "journeyTests": 0, "hostedConfigured": args.hosted_configured,
                      "welcomeTests": welcome, "hostedContractTests": 0}
            (evidence / "tests.json").write_text(json.dumps(counts, indent=2) + "\n")
            return

        shutil.copytree(scratch.parent / "media", fixture())
        if args.demo:
            with service(args.qr_file, scratch) as qr:
                stage_code(qr, fixture())
                (fixture() / "interactive").touch()
                run(*SIM, "launch", udid, BUNDLE, "-weekend-fixture")
                developer = Path(run("xcode-select", "-p"))
                hub = developer.parent / "Applications/DeviceHub.app"
                if hub.is_dir():
                    run("open", hub)
                    print(f"In Device Hub, select the booted Weekend-{size} simulator.", flush=True)
                else:
                    run("open", "-a", "Simulator", "--args", "-CurrentDeviceUDID", udid)
                input("Tap Use simulator code, pair, and curate Sunny Park. Press Return here to finish. ")
            return

        hosted_count = 0
        if args.hosted_configured and not args.unit_only:
            if args.hosted_accessibility:
                run(*SIM, "ui", udid, "content_size", "accessibility-extra-extra-extra-large")
                run(*SIM, "ui", udid, "appearance", "dark")
                run(*SIM, "ui", udid, "increase_contrast", "enabled")
            for name, source in (("Curator-B.jpg", "IMG_0002.jpg"), ("Curator-A.jpg", "IMG_0001.jpg")):
                shutil.copyfile(scratch.parent / "media" / source, scratch / name)
                run(*SIM, "addmedia", udid, scratch / name)
            hosted_count = hosted_journey(scratch, evidence, fixture, suite, args.source, args.hosted_accessibility)
            if args.hosted_journey_only:
                return
        run(*SIM, "privacy", udid, "grant", "photos", BUNDLE)
        native = scratch / "native"
        native.mkdir()
        focus = scratch / "focus"
        focus.mkdir()
        with service(None, native) as qr, service(None, focus, focus=True, controls=True) as internal:
            stage_code(qr, fixture(), "native-pair.json")
            # Only this internally started stub may exercise the live protocol.
            # Never accept an external live QR for the journey.
            stage_code(internal, fixture(), "focus-pair.json", scripted=True)
            for name in ("hold.json", "legacy.json", "legacy-fresh.json"):
                stage_code(focus / name, fixture(), name, scripted=True)
            for image in (focus / "prints").glob("*/*.jpg"):
                shutil.copyfile(image, fixture() / f"moon-{image.parent.name}-{image.name}")
            unit_bundle, units = suite("WeekendTests", "-only-testing:WeekendTests", "-skip-testing:WeekendTests/RevocationTests",
                             "-skip-testing:WeekendTests/ConsentPairingTests",
                             "-skip-testing:WeekendTests/InterruptedPairingTests")
            hosted_contracts = hosted_contract_count(unit_bundle) if args.hosted_configured else 0
            if units < hosted_contracts:
                raise GateError("Inconsistent hosted contract test aggregate")
        run(*SIM, "privacy", udid, "revoke", "photos", BUNDLE)
        consent = scratch / "consent"
        consent.mkdir()
        with service(None, consent, focus=True) as internal:
            stage_code(internal, fixture(), "consent-control.json", scripted=True)
            _, revoked = suite("RevocationTests", "-only-testing:WeekendTests/RevocationTests",
                               "-only-testing:WeekendTests/ConsentPairingTests")
            counts = {"unitTests": units + revoked, "journeyTests": 0, "hostedConfigured": args.hosted_configured,
                      "welcomeTests": welcome, "hostedContractTests": hosted_contracts}
            if not args.unit_only:
                large = scratch / "accessibility"
                large.mkdir()
                run(*SIM, "ui", udid, "content_size", "accessibility-extra-extra-extra-large")
                bundle, accessible = suite("Accessibility", "-only-testing:WeekendJourney/JourneyTests/testAccessibleConsent")
                screenshots(bundle, large, evidence, ("19-large-ai", "20-large-samples", "21-large-audio", "22-large-cancel"))
                run(*SIM, "ui", udid, "content_size", "large")
                bundle, declined = suite("Consent", "-only-testing:WeekendJourney/JourneyTests/testDeclineScriptedAI")
                screenshots(bundle, consent, evidence, ("17-recipient", "18-limit"))
        if not args.unit_only:
            recovery = scratch / "recovery"
            recovery.mkdir()
            with service(None, recovery, focus=True, controls=True):
                stage_code(recovery / "interrupted.json", fixture(), "interrupted.json", scripted=True)
                _, prepared = suite("Interrupted", "-only-testing:WeekendTests/InterruptedPairingTests")
                counts["unitTests"] += prepared
                bundle, recovered = suite("Recovery", "-only-testing:WeekendJourney/JourneyTests/testRecovery")
                screenshots(bundle, recovery, evidence, ("25-interrupted", "26-opt-out", "27-balance"))
            setup = scratch / "setup"
            setup.mkdir()
            run(*SIM, "ui", udid, "content_size", "accessibility-extra-extra-extra-large")
            run(*SIM, "ui", udid, "appearance", "dark")
            run(*SIM, "ui", udid, "increase_contrast", "enabled")
            bundle, pairing = suite("Pairing", "-only-testing:WeekendJourney/JourneyTests/testAccessibleSetup")
            screenshots(bundle, setup, evidence, ("23-large-scan", "24-large-paste"))
            run(*SIM, "ui", udid, "content_size", "large")
            run(*SIM, "ui", udid, "appearance", "light")
            run(*SIM, "ui", udid, "increase_contrast", "disabled")
            with service(args.qr_file, scratch) as qr:
                stage_code(qr, fixture())
                bundle, weekend = suite("WeekendJourney", "-only-testing:WeekendJourney/JourneyTests/testWeekend")
                counts["journeyTests"] = accessible + declined + recovered + pairing + weekend
                counts["hostedJourneyTests"] = hosted_count
                screenshots(bundle, scratch, evidence)
                receipt = json.loads((fixture() / "receipt.json").read_bytes())
                if (receipt["destination"] != "127.0.0.1" or receipt["originals"] or receipt["pinFailures"]
                        or receipt["receivedBytes"] != receipt["postedBytes"] or receipt["receivedBytes"] <= 0
                        or receipt["reviewed"] != receipt["items"] or receipt["audioBytes"]):
                    raise GateError("Transfer receipt did not reconcile")
                (evidence / "receipt.json").write_text(json.dumps(receipt, indent=2) + "\n")
                print(f"Gate {receipt['items']} items and {receipt['postedBytes']} decoded bytes", flush=True)
        (evidence / "tests.json").write_text(json.dumps(counts, indent=2) + "\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--evidence-dir", type=Path, default=ROOT / ".state/ios")
    parser.add_argument("--private-results", type=Path, default=IOS / ".state/private-results")
    parser.add_argument("--device", choices=("compact", "large", "both"), default="both")
    parser.add_argument("--case", choices=("small", "scale"), default="small")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--unit-only", action="store_true", help="Run native XCTest including the private fixture server")
    mode.add_argument("--hosted-journey-only", action="store_true", help="Run only the offline selection-to-share walkthrough")
    mode.add_argument("--welcome-only", action="store_true", help="Build both app configurations and run only the offline welcome UI test")
    mode.add_argument("--demo", action="store_true", help="Interact with the synthetic fixture in Simulator")
    parser.add_argument("--hosted-accessibility", action="store_true", help="Exercise the hosted journey with maximum text and increased contrast in dark mode")
    parser.add_argument("--hosted-configured", action="store_true", help="Build with the fixed staging origin for offline UI verification only")
    parser.add_argument("--qr-file", type=Path, help="One fresh private loopback pairing, for one simulator")
    args = parser.parse_args()
    if args.hosted_accessibility and not args.hosted_journey_only:
        parser.error("--hosted-accessibility requires --hosted-journey-only")
    if args.hosted_journey_only and (not args.hosted_configured or args.qr_file):
        parser.error("Hosted journey requires --hosted-configured and its internal fixture")
    if args.demo and args.device == "both":
        args.device = "large"
    if args.demo and not sys.stdin.isatty():
        parser.error("Interactive mode needs a terminal")
    if args.qr_file and (args.device == "both" or args.unit_only or args.welcome_only):
        parser.error("A one-use QR requires --device compact or --device large and a UI run")
    if HELPER.is_file() and not os.environ.get("BUILD_SCRATCH_ID"):
        os.execv(HELPER, [str(HELPER), "run", "--", sys.executable, *sys.argv])
    os.umask(0o077)
    args.evidence_dir.mkdir(exist_ok=True, parents=True)
    if args.private_results.resolve().is_relative_to(args.evidence_dir.resolve()):
        raise GateError("Store private results outside the sanitized evidence directory")
    args.private_results.mkdir(exist_ok=True, parents=True, mode=0o700)
    scratch_root = os.environ.get("BUILD_SCRATCH_DIR")
    if scratch_root and any(p.resolve().is_relative_to(Path(scratch_root).resolve())
                            for p in (args.evidence_dir, args.private_results)):
        raise GateError("Choose durable evidence storage outside build scratch")
    if args.hosted_configured and not (args.demo or args.unit_only or args.welcome_only):
        args.source = hosted_source()
    with tempfile.TemporaryDirectory(dir=scratch_root) as directory:
        scratch = Path(directory)
        dd = Path(os.environ.get("BUILD_SCRATCH_XCODE", scratch / "DerivedData"))
        print("Gate preparing synthetic media and Xcode build", flush=True)
        if not args.welcome_only:
            run(sys.executable, "-m", "fixtures.weekend", scratch / "media", "--case", args.case)
        generic = [*PROJECT, "-destination", "generic/platform=iOS Simulator", "-derivedDataPath", dd,
                   "ARCHS=" + platform.machine(), hosted_setting(args.hosted_configured)]
        if args.demo:
            run(*generic, "-configuration", "Debug", "build")
            check_hosted_plist(dd, "Debug", args.hosted_configured)
        else:
            run(*generic, "-configuration", "Release", "build")
            check_hosted_plist(dd, "Release", args.hosted_configured)
            run(*generic, "-configuration", "Debug", "build-for-testing")
            check_hosted_plist(dd, "Debug", args.hosted_configured)
        for size in ("compact", "large") if args.device == "both" else (args.device,):
            tests(args, size, scratch / size, args.evidence_dir / size, dd)
    print("Demo closed" if args.demo else "Gate passed", flush=True)


if __name__ == "__main__":
    try:
        main()
    except GateError as error:
        sys.exit(str(error))
    except (OSError, ValueError, KeyError, StopIteration, subprocess.SubprocessError) as error:
        import traceback
        line = next(frame.lineno for frame in reversed(traceback.extract_tb(error.__traceback__))
                    if frame.filename == __file__)
        sys.exit(f"iOS gate failed at step {line} ({type(error).__name__})")
