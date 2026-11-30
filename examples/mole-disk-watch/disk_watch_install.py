"""Install the reviewed checkout's Disk Watch payload, with an inspectable plan."""

import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from urllib.request import urlopen

import disk_watch as watch

MOLE_REF = "9c8d45cfa256df5fdce8c804e28b6b486bd6efaf"  # Official Mole V1.75.0.
MOLE_URL = f"https://raw.githubusercontent.com/tw93/Mole/{MOLE_REF}/skills/mole"
MOLE_FILES = {
    "SKILL.md": "673f5667a36d95e029451e33718cddd51534e756113f571c4e89ba5abb15ca57",
    "references/macos.md": "3778c26064f16bfee80f282cea9dcc727d148c69445a3f03398daa427e5dc776",
    "references/windows.md": "85367f549e2f821e9c285793033d1147cdd8a85a1d410ae4a7cf1e1fb3ff2230",
}
# Published Labs versions before the install receipt was introduced.
LEGACY = {
    "runtime": {
        "401311bc8ab9e5e9754e81ebd029268dc927ca41e58430dcea8bc78e219e2700",
        "a0dbd331bb160c87f2e66c0391a8877b1b5bf551e3b367a6942ae27709fb7d49",
        "abf3d3f0bd46fefd8f0cb02a0d4b2e4a539956effa61292b3fad1732e448cf63",
        "de778b3f37bb5059229b6f5f3f512d3a4782737b9f31bb0b830a79d6368a0661",
        "72c6260a536f1c3132983f306d5fc43b52ba689f13ab23c1c38ec3b511dfd95e",
    },
    "skill": {
        "0a0ba9dc9cb39062cedf3af1713f7bb42def291dea15a7cf5c681b0e3cf217bc",
        "5ce27556f46fd945d3b686c85af9597c4c39625ab1160a7e6380ae84e4c932c0",
        "7730f71ecabd019018af10c1b261ece6f76a57837e28f48bfc1d404e7bc1cac1",
        "5d3c77f44e092b868ec1b217c2ade9f384578e44d45fd016d009483f0824dac2",
    },
}


def digest(data):
    return hashlib.sha256(data).hexdigest()


def owned_path(path):
    for item in (path, *path.parents):
        if item == watch.HOME_DIR:
            return
        if item.is_symlink():
            raise ValueError(f"Linked install location needs owner review: {item}")
    raise ValueError(f"Install location is outside home: {path}")


def inspect_file(path):
    owned_path(path)
    if not path.exists():
        return None
    if not path.is_file():
        raise ValueError(f"Expected an ordinary file: {path}")
    return path.read_bytes()


def validate_mole(mole):
    # Some Mole versions initialize logs even when printing version and help.
    with TemporaryDirectory() as probe_home:
        env = {**os.environ, "HOME": probe_home}
        details = watch.run([mole, "--version"], env=env).strip().splitlines()
        version = next((line for line in details if line.startswith("Mole version ")), None)
        if version is None or not any(line.startswith("macOS:") for line in details):
            raise ValueError("Disk Watch requires the macOS edition of Mole")
        for command, flag in (("analyze", "--json"), ("status", "--json"),
                              ("clean", "--dry-run"), ("purge", "--dry-run")):
            if flag not in watch.run([mole, command, "--help"], env=env):
                raise ValueError(f"Installed Mole lacks {command} {flag}")
    return version


def mole_plan(requested):
    mole = shutil.which(requested)
    if not mole:
        if requested != "mo":
            raise ValueError(f"Requested Mole executable could not be found: {requested}")
        brew = shutil.which("brew")
        if not brew:
            raise ValueError("Mole is missing. Set up Homebrew from https://brew.sh/ and rerun the plan.")
        return None, [brew, "install", "mole"], "Install the missing Mole CLI via Homebrew"
    mole = os.path.abspath(mole)
    try:
        version = validate_mole(mole)
    except (ValueError, subprocess.SubprocessError):
        brew = shutil.which("brew")
        if brew:
            prefix = Path(watch.run([brew, "--prefix", "mole"]).strip())
            if prefix.is_dir() and Path(mole).resolve().is_relative_to(prefix.resolve()):
                return mole, [brew, "upgrade", "mole"], "Upgrade the incompatible Homebrew Mole CLI"
        raise ValueError(f"The existing Mole CLI at {mole} needs a compatible macOS version from its installer")
    return mole, None, f"Keep {version} at {mole}"


def existing_mole_skill():
    root = watch.SKILL_DIR.parent / "mole"
    if root.exists() or root.is_symlink():
        skill = root / "SKILL.md"
        macos = root / "references/macos.md"
        if skill.is_file() and macos.is_file():
            text = skill.read_text(encoding="utf-8")
            if text.startswith("---\n") and re.search(r"^name:\s*['\"]?mole['\"]?\s*$",
                                                       text.split("---", 2)[1], re.M):
                return root
        raise ValueError(f"Existing Mole skill needs owner review: {root}")
    return None


def fetch_mole_skill():
    files = {}
    for name, expected in MOLE_FILES.items():
        with urlopen(f"{MOLE_URL}/{name}", timeout=20) as response:
            data = response.read(65537)
        if len(data) > 65536 or digest(data) != expected:
            raise ValueError(f"Official Mole skill checksum mismatch: {name}")
        files[name] = data
    return files


def install_mole_skill(files):
    if not files:
        return
    root = watch.SKILL_DIR.parent / "mole"
    owned_path(root)
    root.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=root.parent) as temporary:
        staged = Path(temporary) / "mole"
        for name, data in files.items():
            destination = staged / name
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_bytes(data)
        if root.exists() or root.is_symlink():
            raise ValueError(f"Mole skill appeared after preflight: {root}")
        staged.rename(root)


def schedule_plan(enable, hour, plist, runtime):
    previous = inspect_file(plist)
    current = plistlib.loads(previous) if previous is not None else None
    if current is not None:
        if not isinstance(current, dict):
            raise ValueError(f"Existing schedule needs owner review: {plist}")
        args = current.get("ProgramArguments", [])
        clock = current.get("StartCalendarInterval", {})
        if (current.get("Label") != watch.LABEL or not isinstance(args, list) or len(args) != 6
                or args[1:4] != [str(runtime), "check", "--mole"] or args[5] != "--notify"
                or not all(isinstance(arg, str) for arg in args) or not isinstance(clock, dict)
                or set(clock) != {"Hour", "Minute"}
                or type(clock["Hour"]) is not int or not 0 <= clock["Hour"] <= 23
                or type(clock["Minute"]) is not int or not 0 <= clock["Minute"] <= 59):
            raise ValueError(f"Existing schedule needs owner review: {plist}")
    if not enable and hour is None:
        if current:
            if not all(Path(args[i]).is_file() for i in (0, 4)):
                raise ValueError("Existing schedule references missing executables. Review with install --schedule --plan.")
            return None, previous, f"Keep the existing daily schedule at {clock['Hour']:02d}:{clock['Minute']:02d}"
        return None, previous, "Install for on-demand use"
    clock = {"Hour": hour if hour is not None else (clock["Hour"] if current else 9),
             "Minute": clock["Minute"] if current and hour is None else 0}
    domain = f"gui/{os.getuid()}"
    watch.run(["/bin/launchctl", "print", domain])
    return (domain, clock), previous, f"Register daily checks at {clock['Hour']:02d}:{clock['Minute']:02d}"


def apply_schedule(schedule, previous, plist, runtime, mole):
    if schedule is None:
        return
    domain, clock = schedule
    if inspect_file(plist) != previous:
        raise ValueError("The LaunchAgent file changed after preflight")
    service = f"{domain}/{watch.LABEL}"
    result = subprocess.run(["/bin/launchctl", "print", service], capture_output=True, text=True)
    if result.returncode == 0 and previous is None:
        raise ValueError("A registered Disk Watch job exists without its expected plist. Inspect it before installing.")
    if re.search(r"^\s*state = running$", result.stdout, re.M):
        raise ValueError("The current Disk Watch check is running. Retry after it finishes.")
    config = {
        "Label": watch.LABEL,
        "ProgramArguments": [sys.executable, str(runtime), "check", "--mole", mole, "--notify"],
        "StartCalendarInterval": clock, "RunAtLoad": False, "Umask": 0o077,
        "EnvironmentVariables": {"PATH": f"{Path(mole).parent}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"},
    }
    encoded = plistlib.dumps(config)
    if previous and plistlib.loads(previous) == config and result.returncode == 0:
        return
    plist.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=plist.parent) as directory:
        candidate = Path(directory) / plist.name
        candidate.write_bytes(encoded)
        watch.run(["/usr/bin/plutil", "-lint", str(candidate)])
        if result.returncode == 0:
            watch.run(["/bin/launchctl", "bootout", service])
        watch.atomic_write(plist, encoded)
        try:
            watch.run(["/bin/launchctl", "bootstrap", domain, str(plist)])
        except (OSError, subprocess.SubprocessError) as error:
            if previous is not None:
                watch.atomic_write(plist, previous)
            else:
                plist.unlink()
            raise ValueError("LaunchAgent registration failed. Restored the prior plist state. "
                             "Check the registration before rerunning the plan.") from error


def install(requested_mole, hour, enable, plan_only, revision, expected):
    if revision and not re.fullmatch(r"[a-f0-9]{40}", revision):
        raise ValueError("Use the checkout's full Git commit as --revision")
    source = Path(__file__).resolve().parent
    payload = {"runtime": (source / "disk_watch.py").read_bytes(),
               "skill": (source / "skill/mole-disk-watch/SKILL.md").read_bytes()}
    files = {"runtime": watch.DATA_DIR / "disk_watch.py", "skill": watch.SKILL_DIR / "SKILL.md"}
    receipt = watch.DATA_DIR / "install-receipt.json"
    receipt_data = inspect_file(receipt)
    managed = json.loads(receipt_data) if receipt_data is not None else {}
    if (not isinstance(managed, dict) or not isinstance(managed.get("files", {}), dict)
            or not all(isinstance(value, str) for value in managed.get("files", {}).values())):
        raise ValueError(f"Existing install receipt needs owner review: {receipt}")
    hashes = {key: digest(data) for key, data in payload.items()}
    existing = {}
    for key, path in files.items():
        data = inspect_file(path)
        existing[key] = None if data is None else digest(data)
        known = LEGACY[key] | {hashes[key], managed.get("files", {}).get(key)}
        if existing[key] is not None and existing[key] not in known:
            raise ValueError(f"Modified or unmanaged Disk Watch file needs owner review: {path}")

    mole, brew_command, cli_action = mole_plan(requested_mole)
    official = existing_mole_skill()
    if official is None:
        owned_path(watch.SKILL_DIR.parent / "mole")
    plist = watch.HOME_DIR / "Library/LaunchAgents" / f"{watch.LABEL}.plist"
    schedule, previous, schedule_action = schedule_plan(enable, hour, plist, files["runtime"])
    plan = {"revision": revision, "cli": cli_action, "brew_command": brew_command,
            "mole_skill": (f"Keep the existing Mole skill at {official}" if official
                           else f"Install the official Mole skill from V1.75.0 ({MOLE_REF})"),
            "installer": digest(Path(__file__).read_bytes()), "files": hashes,
            "existing": existing, "schedule": schedule_action,
            "prior_plist": digest(previous) if previous else None}
    token = digest(json.dumps(plan, sort_keys=True).encode())
    print(f"Disk Watch plan\n  {cli_action}\n  {plan['mole_skill']}\n  {schedule_action}", flush=True)
    for key, path in files.items():
        if existing[key] == hashes[key]:
            action = "Keep"
        else:
            action = "Install" if existing[key] is None else "Update"
        print(f"  {action} {path}", flush=True)
    print(f"  Receipt: {receipt}", flush=True)
    if brew_command:
        print("  Homebrew may fetch formula dependencies.", flush=True)
    if schedule:
        print(f"  LaunchAgent: {plist}", flush=True)
    print(f"PLAN {token}", flush=True)
    if plan_only:
        return
    if expected and token != expected:
        raise ValueError("The installation plan changed. Review the new plan before proceeding.")

    upstream = fetch_mole_skill() if official is None else {}
    if brew_command:
        env = {**os.environ, "HOMEBREW_NO_AUTO_UPDATE": "1", "HOMEBREW_NO_INSTALL_CLEANUP": "1"}
        subprocess.run(brew_command, check=True, env=env, timeout=600)
        discovered = shutil.which(requested_mole)
        if not discovered:
            raise ValueError("Mole is still missing from PATH after Homebrew setup")
        mole = os.path.abspath(discovered)
    version = validate_mole(mole)
    install_mole_skill(upstream)

    for key, path in files.items():
        current = inspect_file(path)
        if (digest(current) if current is not None else None) != existing[key]:
            raise ValueError(f"Disk Watch file changed after preflight: {path}")
        if existing[key] != hashes[key]:
            path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            watch.atomic_write(path, payload[key], mode=0o644 if key == "skill" else 0o600)
    apply_schedule(schedule, previous, plist, files["runtime"], mole)
    if not existing_mole_skill() or any(digest(path.read_bytes()) != hashes[key] for key, path in files.items()):
        raise ValueError("Installed files did not pass verification")
    help_text = watch.run([sys.executable, "-B", str(files["runtime"]), "help"])
    if "What's taking up space?" not in help_text:
        raise ValueError("Installed Disk Watch manual did not pass verification")
    completed = {"files": hashes, "revision": revision or managed.get("revision"),
                 "mole": version, "daily": plist.is_file()}
    encoded = (json.dumps(completed, indent=2) + "\n").encode()
    if receipt_data != encoded:
        watch.atomic_write(receipt, encoded)
    print(f"Verified {version}, Mole skill files, and Disk Watch.\n{help_text}", end="")
