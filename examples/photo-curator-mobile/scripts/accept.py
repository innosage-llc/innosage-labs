"""Rebuild all local proof. Never promote a partial or skipped run to acceptance."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
import uuid

ROOT = Path(__file__).resolve().parents[1]
LABS = ROOT.parents[1]
DESKTOP = ROOT.parent / "is-photo-curator-v2.1"
PYTHON = [sys.executable, "-B"]
HELPER = Path.home() / ".local/bin/with-build-scratch"


class Failure(Exception):
    pass


def check(condition, message):
    if not condition:
        raise Failure(message)


def save(path, value):
    path.write_text(json.dumps(value, indent=2, sort_keys=True) + "\n")


def run(*args, cwd=ROOT, concurrent=False, timeout=1200, quiet=False):
    if concurrent and os.getenv("BUILD_SCRATCH_ID"):
        args = (HELPER, "join", os.environ["BUILD_SCRATCH_ID"], "--", *args)
    result = subprocess.run(args, cwd=cwd, stdout=subprocess.DEVNULL if quiet else subprocess.PIPE,
                            stderr=subprocess.STDOUT,
                            timeout=timeout, text=True)
    if result.returncode:
        # Keep raw logs, temporary file paths and developer identities out of public receipts.
        for line in (result.stdout or "").splitlines():
            if re.match(r"^(?:FAIL|ERROR): [a-zA-Z0-9_]+ ", line) or line.startswith("Gate "):
                print(line[:110], flush=True)
        raise Failure(f"{Path(args[0]).name} {args[1]} exited {result.returncode}")
    return result.stdout


def tests(directory, cwd=ROOT, *, concurrent=False):
    log = run(*PYTHON, "-m", "unittest", "discover", "-s", directory, "-v",
              cwd=cwd, concurrent=concurrent)
    matches = re.findall(r"^Ran (\d+) tests? in ", log, re.MULTILINE)
    check(matches and int(matches[-1]) > 0 and re.search(r"^OK$", log, re.MULTILINE),
          f"Skipped or missing tests in {directory}")
    return int(matches[-1])


def offline_base(base, source, donor, prepared):
    # Reuse only site-packages from an explicitly identified, cached runtime.
    # Both Dockerfiles still install/check the pinned requirements without egress.
    check(re.fullmatch("sha256:[0-9a-f]{64}", source), "need a local immutable dependency image")
    def layers(image):
        return json.loads(run("docker", "image", "inspect", "--format", "{{json .RootFS.Layers}}", image))
    pinned = layers(base)
    check(pinned and layers(source)[:len(pinned)] == pinned, "dependency image uses a different Python")
    run("docker", "tag", source, donor)
    path = "/usr/local/lib/python3.13/site-packages/"
    recipe = f"FROM {base}\nCOPY --from={donor} {path} {path}\n"
    build = subprocess.run(["docker", "build", "--network", "none", "--pull=false", "--quiet",
                            "-t", prepared, "-"], input=recipe, text=True, capture_output=True, timeout=600)
    check(build.returncode == 0, "offline dependency preparation failed")


def container(offline_dependencies=None):
    suffix = uuid.uuid4().hex
    name = f"weekend-local-check:{suffix}"
    base = f"weekend-python:{suffix}"
    hosted = f"weekend-hosted-check:{suffix}"
    hosted_test = f"weekend-hosted-verification:{suffix}"
    image = (ROOT / "backend/Dockerfile").read_text().splitlines()[0].split("=", 1)[1]
    digest = image.split("@")[1]
    hosted_base = (ROOT / "backend/Dockerfile.hosted").read_text().splitlines()[0].split("=", 1)[1]
    check(hosted_base == image, "hosted runtime base differs")
    check(re.fullmatch("sha256:[0-9a-f]{64}", digest), "missing Python digest")
    # Use the exact cached index when present. BuildKit may otherwise insist on
    # contacting a registry, even in an environment with the image preloaded.
    cached = subprocess.run(["docker", "image", "inspect", "python@" + digest],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0
    donor = f"weekend-dependencies:{suffix}"
    prepared = f"weekend-prepared:{suffix}"
    check(cached or not offline_dependencies, "offline gate needs the pinned Python image cached")
    options = []
    if cached:
        run("docker", "tag", "python@" + digest, base)
        options = ["--pull=false", "--build-arg", "PYTHON_IMAGE=" + base]
    try:
        if offline_dependencies:
            offline_base(base, offline_dependencies, donor, prepared)
            options = ["--network", "none", "--pull=false", "--build-arg", "PYTHON_IMAGE=" + prepared]
        run("docker", "build", "--quiet", *options, "-t", name, "-f", "backend/Dockerfile", ".",
            quiet=True)
        try:
            receipt = run("docker", "run", "--rm", "--network", "none", "--read-only",
                          "--tmpfs", "/tmp:rw,noexec,nosuid,size=32m", "--cap-drop", "ALL",
                          name, "python", "-B", "-m", "backend.smoke")
            check("PASS" in receipt, "no isolated container result")
        finally:
            run("docker", "image", "rm", name)
        try:
            run("docker", "build", "--quiet", *options, "--target", "runtime", "-t", hosted,
                "-f", "backend/Dockerfile.hosted", ".", quiet=True)
            runtime = run("docker", "run", "--rm", "--network", "none", "--read-only",
                          "--cap-drop", "ALL", "--security-opt", "no-new-privileges", hosted,
                          "python", "-B", "-c",
                          "import os,pathlib,backend.hosted,backend.hosted_worker,backend.hosted_deploy_runtime; "
                          "assert os.getuid()!=0 and not list(pathlib.Path('/app/backend').glob('test_*.py')); "
                          "print('HOSTED_RUNTIME_OK')")
            check("HOSTED_RUNTIME_OK" in runtime, "hosted package isolation")
            runtime_id = run("docker", "image", "inspect", "--format", "{{.Id}}", hosted).strip()
            check(re.fullmatch(r"sha256:[0-9a-f]{64}", runtime_id), "unverified role-test runtime")
            run(*PYTHON, "scripts/verify_docker_role_files.py", "--runtime-image", runtime_id)
            run("docker", "build", "--quiet", *options, "--target", "verification", "-t", hosted_test,
                "-f", "backend/Dockerfile.hosted", ".", quiet=True)
            linux = run("docker", "run", "--rm", "--network", "none", "--read-only",
                        "--tmpfs", "/tmp:rw,noexec,nosuid,size=128m", "--cap-drop", "ALL",
                        "--security-opt", "no-new-privileges", hosted_test)
            check(re.search(r"^Ran 10 tests? in ", linux, re.MULTILINE)
                  and re.search(r"^OK$", linux, re.MULTILINE), "Linux hosted SDK/confinement check incomplete")
        finally:
            for tag in (hosted_test, hosted):
                if subprocess.run(["docker", "image", "inspect", tag], stdout=subprocess.DEVNULL,
                                  stderr=subprocess.DEVNULL).returncode == 0:
                    run("docker", "image", "rm", tag)
    finally:
        if offline_dependencies:
            for tag in (prepared, donor):
                if subprocess.run(["docker", "image", "inspect", tag], capture_output=True).returncode == 0:
                    run("docker", "image", "rm", tag)
        if cached:
            run("docker", "image", "rm", base)
    return {"network": "none", "base": image, "offlineDependencies": offline_dependencies, "smoke": "passed",
            "hostedRuntime": "non-root no tests packaged", "namedVolumeRoleStartup": "passed",
            "roleProfiles": ["synthetic-v2", "testers"],
            "linuxSDKConfinement": 2, "linuxDeploymentPlan": 8}


def review(out, offline_dependencies=None):
    results = {"contractAndIntegration": tests("tests"), "backend": tests("backend")}
    check("PASS" in run(*PYTHON, "-m", "backend.smoke"), "startup missing")
    for name, module in (("transport", "fixtures.trial"), ("burstSDK", "backend.sdk_smoke"),
                         ("mixedSDK", "fixtures.codex_replay"), ("moonrise", "fixtures.focus"),
                         ("desktop", "fixtures.reference")):
        data = json.loads(run(*PYTHON, "-m", module))
        save(out / (name + ".json"), data)
    results["container"] = container(offline_dependencies)
    return results


def regression(out):
    count = tests("tests", DESKTOP, concurrent=True)
    result = out / "desktop-health.json"
    run(*PYTHON, "scripts/run_promise_health.py", "--include-ui", "--include-tier3-dryrun",
        "--out", result, "--quiet", concurrent=True, cwd=DESKTOP)
    health = json.loads(result.read_text())
    metrics = health["summary"]
    check(health["all_implemented_passed"] and metrics["passed"] == len(health["promises"])
          and metrics["passed"] > 0, "desktop promises missing or skipped")
    # The dry-run scorer checks the golden fixture without a model call.
    return {"unit": count, "promises": metrics["passed"], "tier3": "golden self-check"}


def compare_phone(receipt, expected):
    from fixtures.weekend import manifest

    baseline = json.loads((ROOT / "fixtures/baseline.json").read_text())
    catalog = {row["id"]: row for row in manifest("small" if expected == 11 else "scale")}
    check(len(catalog) == expected, "unknown phone case")
    check(receipt["items"] == receipt["reviewed"] == expected
          and receipt["receivedBytes"] == receipt["postedBytes"] > 0
          and receipt["originals"] == receipt["audioBytes"] == receipt["pinFailures"] == 0
          and receipt["destination"] == "127.0.0.1" and receipt["provider"] == "Offline replay"
          and receipt["usageUSD"] == 0, "invalid phone proof")
    counts = receipt["counts"]
    check(counts["preview"] == (8 if expected == 11 else 100)
          and counts["frames"] == (4 if expected == 11 else 11)
          and counts["detail"] == 1 and counts["clip"] == (2 if expected == 11 else 4)
          and not counts.get("audio"),
          "incomplete phone evidence")
    members = receipt["eventMembers"]
    check(len(members) == receipt["eventCount"] and all(members)
          and sorted(key for group in members for key in group) == sorted(catalog),
          "events must cover each asset exactly once")
    videos = {key for key, row in catalog.items() if row["kind"] == "video"}
    photos = receipt["photos"]
    check(len(photos) == len(set(photos)) == (6 if expected == 11 else 9)
          and set(photos) <= catalog.keys() - videos and sorted(receipt["videos"]) == sorted(videos)
          and receipt["highlights"].keys() == videos, "incomplete or misclassified picks")
    for key, bounds in receipt["highlights"].items():
        duration = catalog[key]["durationMs"]
        check(isinstance(bounds, list) and len(bounds) == 2 and all(type(t) is int for t in bounds)
              and (bounds == [0, 0] if duration == 4000 else 0 <= bounds[0] < bounds[1] <= duration),
              "invalid excerpt or whole take")
    matched = set(baseline["matched"])
    groups = sorted(sorted(matched.intersection(group)) for group in receipt["eventMembers"])
    check(sorted(matched.intersection(receipt["photos"])) == baseline["photoPicks"]
          and groups == baseline["events"]
          and sorted(matched.intersection(videos)) == sorted(baseline["videos"])
          and receipt["eventCount"] == len(baseline["events"])
          and receipt["sceneCount"] >= len(baseline["events"]), "phone selection drift")
    start, end = receipt["highlights"]["a010"]
    check(0 <= start <= baseline["speechMs"][0] and baseline["speechMs"][1] <= end <= 10000,
          "phone excerpt missed greeting")
    return {"matched": len(matched), "differentPhotos": [], "highlightMs": [start, end]}


def native(out):
    results = {}
    # The no-host build must remain safe, independently of the configured beta build.
    run(*PYTHON, "ios/verify.py", "--device", "compact", "--welcome-only",
        "--evidence-dir", out / "ios-unconfigured", "--private-results", out.with_name(out.name + "-private"),
        timeout=1550)
    blank = json.loads((out / "ios-unconfigured/compact/tests.json").read_text())
    check(blank.get("hostedConfigured") is False
          and blank == {"unitTests": 0, "journeyTests": 0, "hostedConfigured": False, "welcomeTests": 1, "hostedContractTests": 0},
          "unconfigured iOS welcome proof incomplete")
    results["unconfiguredWelcome"] = blank
    for device, case, expected in (("compact", "small", 11), ("large", "scale", 110)):
        print(f"Running iPhone {device} with {expected} items", flush=True)
        run(*PYTHON, "ios/verify.py", "--device", device, "--case", case, "--hosted-configured",
            "--evidence-dir", out / "ios", "--private-results", out.with_name(out.name + "-private"),
            timeout=1550)
        folder = out / "ios" / device
        counts = json.loads((folder / "tests.json").read_text())
        receipt = json.loads((folder / "receipt.json").read_text())
        check(counts.get("unitTests", 0) > 0 and counts.get("journeyTests") == 5
              and counts.get("hostedJourneyTests") == 1 and counts.get("hostedConfigured") is True and counts.get("welcomeTests") == 1
              and counts.get("hostedContractTests") == 6,
              "configured iOS suite incomplete")
        results[device] = dict(counts, transfer=receipt, comparison=compare_phone(receipt, expected))
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--evidence", type=Path, default=os.getenv("PHOTO_CURATOR_EVIDENCE"),
                        help="new directory outside the checkout")
    parser.add_argument("--offline-dependencies", help="reuse locally cached packages from this image ID, build without network")
    parser.add_argument("--core-only", action="store_true",
                        help="development check, excludes iOS and desktop regressions")
    args = parser.parse_args()
    if args.evidence:
        out = args.evidence.resolve()
        check(not out.is_relative_to(LABS), "store proof outside the checkout")
        if os.getenv("BUILD_SCRATCH_DIR"):
            check(not out.is_relative_to(Path(os.environ["BUILD_SCRATCH_DIR"]).resolve()),
                  "evidence must be outside scratch")
        out.mkdir(mode=0o700, parents=True)
    else:
        parent = Path.home() / "PhotoCuratorChecks"
        parent.mkdir(mode=0o700, exist_ok=True)
        out = Path(tempfile.mkdtemp(prefix="weekend-", dir=parent))

    started = time.monotonic()
    sha = run("git", "rev-parse", "HEAD").strip()
    dirty = bool(run("git", "status", "--porcelain", cwd=LABS))
    report = {"revision": sha, "dirty": dirty, "result": "incomplete",
              "provider": "not run, offline gate", "physicalDevice": "not run"}
    print(f"Weekend check {out.name} at {sha}", flush=True)
    save(out / "summary.json", report)
    try:
        report["checks"] = review(out, args.offline_dependencies)
        print("Backend, SDK protocol, transport, packaging and desktop reference passed", flush=True)
        if args.core_only:
            report["result"] = "development checks only"
            return
        with ThreadPoolExecutor(max_workers=1) as executor:
            desktop = executor.submit(regression, out)
            report["ios"] = native(out)
            report["regression"] = desktop.result()
        check(sha == run("git", "rev-parse", "HEAD").strip(), "revision changed")
        if not dirty:
            check(not run("git", "status", "--porcelain", cwd=LABS), "dirty test checkout")
        report["result"] = "local automation passed"
        print(json.dumps(report, sort_keys=True), flush=True)
    finally:
        report["elapsedSeconds"] = round(time.monotonic() - started, 2)
        save(out / "summary.json", report)


if __name__ == "__main__":
    try:
        main()
    except (Failure, OSError, ValueError, subprocess.TimeoutExpired) as error:
        sys.exit("Gate failed. " + (str(error) if isinstance(error, Failure) else type(error).__name__))
