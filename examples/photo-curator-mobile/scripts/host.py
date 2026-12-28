"""Stage reviewed code and manage only this user's private Photo Curator login agent."""
import argparse
import http.client
import ipaddress
import json
import os
from pathlib import Path
import plistlib
import re
import shlex
import shutil
import ssl
import stat
import subprocess
import sys
import tempfile
import time

ROOT = Path.home() / "Library/Application Support/PhotoCuratorMobile"
LABEL = "local.PhotoCuratorMobile.review"
AGENT = Path.home() / "Library/LaunchAgents" / (LABEL + ".plist")
DOMAIN = f"gui/{os.getuid()}"
TARGET = DOMAIN + "/" + LABEL
SOURCE = Path(__file__).resolve().parents[1]
FILES = ("jobs.py", "storage.py", "server.py", "private.py", "protocol.py", "reviewer.py",
         "comparison.py", "replay.py", "credentials.py", "requirements.txt", "review_support/answer.py",
         "review_support/transport.py", "review_support/evidence.py", "review_support/turn.py",
         "review_support/linux_sandbox.py",
         "review_support/SKILL.md")


def require(value):
    if not value:
        raise ValueError("Private agent precondition failed")


def execute(*args, cwd=None):
    return subprocess.run(args, check=True, cwd=cwd, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL).stdout.strip()


def directory(path):
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    require(path.resolve() == path and path.stat().st_uid == os.getuid()
            and not path.stat().st_mode & 0o077)
    return path


def atomic(path, data, mode=0o600):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        f.write(data)
        os.fchmod(f.fileno(), mode)
    os.replace(f.name, path)


def version(revision):
    require(re.fullmatch("[a-f0-9]{40}", revision))
    return ROOT / "releases" / revision


def stage(revision):
    output = version(revision)
    # Use only Git blobs. A developer's .env, fixture data or ignored file
    # cannot accidentally become part of a permanent installation.
    def git(*args):
        if args[0] == "show":
            return subprocess.check_output(["git", *args], cwd=SOURCE, stderr=subprocess.DEVNULL)
        return execute("git", *args, cwd=SOURCE)
    require(git("config", "--get", "remote.origin.url") in (
        b"git@github.com:innosage-llc/innosage-labs.git", b"https://github.com/innosage-llc/innosage-labs.git"))
    require(git("rev-parse", "HEAD") == git("rev-parse", "origin/main") == revision.encode())
    require(not git("status", "--porcelain"))
    require(git("ls-remote", "origin", "refs/heads/main").split()[0] == revision.encode())
    require(not output.exists() and sys.version_info[:2] == (3, 14))
    directory(ROOT / "releases")
    output.mkdir()
    try:
        for name in FILES:
            target = output / "backend" / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(git("show", revision + ":examples/photo-curator-mobile/backend/" + name))
        execute(sys.executable, "-I", "-m", "venv", output / "venv")
        python = output / "venv/bin/python"
        execute(python, "-I", "-m", "pip", "install", "--disable-pip-version-check", "-r",
                output / "backend/requirements.txt")
        execute(python, "-I", "-m", "pip", "check")
        execute(python, "-EsB", "-c", "import backend.private, backend.reviewer, openai_codex", cwd=output)
        (output / "host.py").write_bytes(git("show", revision + ":examples/photo-curator-mobile/scripts/host.py"))
        swift = git("show", revision + ":examples/photo-curator-mobile/scripts/ShowCode.swift")
        (output / "ShowCode.swift").write_bytes(swift)
        execute("xcrun", "swiftc", "ShowCode.swift", "-o", "ShowCode", cwd=output)
        (output / "ready").write_text(revision)
    except BaseException:
        shutil.rmtree(output)
        raise


def config(address, port, policy=None):
    subnet = ipaddress.IPv4Interface(address)
    allowed = ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"]
    require(any(subnet.network.subnet_of(ipaddress.IPv4Network(n)) for n in allowed))
    require(subnet.network.prefixlen >= 16 and subnet.ip not in (
        subnet.network.network_address, subnet.network.broadcast_address))
    require(1024 <= port <= 65535)
    settings = dict(host=str(subnet.ip), network=str(subnet.network), port=port, mode="fixture")
    if policy is not None:
        caps = {"jobCents", "totalCents"}
        operator = {"service", "account"}
        managed = {"vaultKeyFile"}
        # No implicit credential, arbitrary policy fields or default paid mode.
        require(type(policy) is dict and set(policy) in (
            caps | operator, caps | managed, caps | managed | operator))
        if operator <= policy.keys():
            require(all(type(policy[k]) is str and 1 <= len(policy[k]) <= 128 for k in operator))
        if "vaultKeyFile" in policy:
            raw = policy["vaultKeyFile"]
            require(type(raw) is str and 0 < len(raw) <= 2048 and all(c.isprintable() for c in raw))
            vault = Path(raw)
            require(vault.is_absolute() and vault.resolve() == vault
                    and not vault.is_relative_to(ROOT) and not vault.is_relative_to(SOURCE))
            # Only validate metadata here. CredentialManager reads this independently
            # at approved activation, never during staging or policy inspection.
            try:
                info = vault.stat()
            except OSError:
                raise ValueError("Private vault key file required") from None
            require(stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid()
                    and not info.st_mode & 0o077 and info.st_nlink == 1)
        require(all(type(policy[k]) is int for k in caps))
        require(54 <= policy["jobCents"] <= policy["totalCents"] <= 1_000_000)
        settings.update(policy, mode="live")
    return settings


def descriptor(revision, mode):
    release = version(revision)
    require(release.resolve() == release and (release / "ready").read_text() == revision)
    args = [str(release / "venv/bin/python"), "-EsB", "-m", "backend.private", "run",
            "--state", str(ROOT / mode)]
    return dict(Label=LABEL, ProgramArguments=args, WorkingDirectory=str(release), RunAtLoad=True,
                KeepAlive=True, ProcessType="Background", ThrottleInterval=10, Umask=0o077,
                StandardOutPath="/dev/null", StandardErrorPath="/dev/null")


def current():
    require(not AGENT.is_symlink())
    if not AGENT.exists():
        return None
    item = plistlib.loads(AGENT.read_bytes())
    mode = Path(item["ProgramArguments"][-1]).name
    rev = Path(item["WorkingDirectory"]).name
    require(mode in ("fixture", "live") and item == descriptor(rev, mode))
    return item


def loaded():
    return subprocess.run(["launchctl", "print", TARGET], stdout=subprocess.DEVNULL,
                          stderr=subprocess.DEVNULL).returncode == 0


def status(item):
    require(item and loaded())
    state = Path(item["ProgramArguments"][-1])
    spec = json.loads((state / "service.json").read_bytes())
    trust = ssl.create_default_context(cafile=str(state / "identity.pem"))
    conn = http.client.HTTPSConnection(spec["host"], spec["port"], context=trust, timeout=3)
    try:
        conn.request("GET", "/health")
        response = conn.getresponse()
        require(response.status == 200 and json.loads(response.read(4096))["mode"] == state.name
                and (state / "pair.sock").is_socket())
    finally:
        conn.close()


def unload():
    if loaded():
        require(current())
        execute("launchctl", "bootout", TARGET)
        for _ in range(50):
            if not loaded():
                return
            time.sleep(0.2)
        raise RuntimeError("Agent still running")


def load(item):
    atomic(AGENT, plistlib.dumps(item))
    execute("launchctl", "bootstrap", DOMAIN, AGENT)
    for _ in range(60):
        try:
            status(item)
            break
        except (ValueError, OSError, http.client.HTTPException):
            time.sleep(0.25)
    else:
        raise RuntimeError("Readiness failed")
    args = item["ProgramArguments"].copy()
    args[4] = "pair"
    script = "#!/bin/sh\nset -eu\ncd " + shlex.quote(item["WorkingDirectory"]) + "\nexec " + shlex.join(args) + "\n"
    atomic(ROOT / "Show Pairing Code.command", script.encode(), 0o700)


def activate(item, previous):
    require(previous or not loaded())
    unload()
    try:
        load(item)
    except BaseException:
        unload()
        if previous:
            load(previous)
        else:
            AGENT.unlink(missing_ok=True)
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("stage", "activate", "restart", "status", "remove"))
    parser.add_argument("--revision")
    parser.add_argument("--address", help="this Mac's private IPv4 address with actual LAN prefix")
    parser.add_argument("--port", type=int, default=8743)
    parser.add_argument("--live-policy", type=Path, help="separately authorized key references, optional managed vault and limits")
    args = parser.parse_args()
    os.umask(0o077)
    require(sys.platform == "darwin" and os.getuid() != 0)
    directory(ROOT)
    if args.command == "stage":
        stage(args.revision)
    else:
        previous = current()
        if args.command == "activate":
            policy = args.live_policy
            if policy is not None:
                require(policy.is_file() and not policy.is_symlink() and not policy.stat().st_mode & 0o077
                        and policy.stat().st_uid == os.getuid())
            spec = config(args.address, args.port, json.loads(policy.read_bytes()) if policy else None)
            item = descriptor(args.revision, spec["mode"])
            file = directory(ROOT / spec["mode"]) / "service.json"
            AGENT.parent.mkdir(exist_ok=True)
            require(not file.is_symlink())
            created = None
            if file.exists():
                require(json.loads(file.read_bytes()) == spec)
            else:
                atomic(file, json.dumps(spec).encode())
                created = file.lstat().st_ino
            try:
                activate(item, previous)
            except BaseException:
                # Roll back only this attempt's new configuration after a
                # confirmed stop or restoration of the other mode. Leave
                # existing identities, configuration and spend untouched.
                if created is not None and (not loaded() or (
                        previous and current() == previous and previous != item)):
                    if file.exists() and file.lstat().st_ino == created:
                        file.unlink()
                raise
        elif args.command == "restart":
            require(previous)
            activate(previous, previous)
        elif args.command == "status":
            status(previous)
        elif args.command == "remove":
            require(previous)
            unload()
            AGENT.unlink()
            (ROOT / "Show Pairing Code.command").unlink(missing_ok=True)
    print("Private agent operation completed:", args.command)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit("Private agent operation failed. Check revision, local network, policy and service health.")
