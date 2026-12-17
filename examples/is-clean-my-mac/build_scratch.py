#!/usr/bin/env python3
"""Keep build scratch until its last owning command finishes."""

import argparse
import fcntl
import json
import os
from contextlib import contextmanager
from pathlib import Path
import re
import shutil
import signal
import stat
import subprocess
import sys
import time
from tempfile import NamedTemporaryFile
from uuid import UUID, uuid4


ROOT = Path.home() / "Library" / "Caches" / "Disk Watch Build Scratch"
RUN_ID = re.compile(r"[0-9a-f]{32}")
FORWARDED_SIGNALS = (signal.SIGINT, signal.SIGTERM, signal.SIGHUP)


def check_private_dir(path):
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise ValueError(f"Expected a private directory owned by this account: {path}")


def open_lock(path, create=False):
    flags = os.O_RDWR | os.O_NOFOLLOW
    if create:
        flags |= os.O_CREAT
    fd = os.open(path, flags, 0o600)
    info = os.fstat(fd)
    if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid():
        os.close(fd)
        raise ValueError(f"Invalid scratch lock: {path}")
    return fd


@contextmanager
def registry(root):
    root.mkdir(mode=0o700, exist_ok=True, parents=True)
    check_private_dir(root)
    fd = open_lock(root / ".registry", create=True)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        yield
    finally:
        os.close(fd)


def simctl(*args):
    return subprocess.run(
        ["/usr/bin/xcrun", "simctl", *args],
        stdout=subprocess.PIPE, text=True, check=True, timeout=30,
    ).stdout


def simulator_inventory():
    devices = json.loads(simctl("list", "devices", "--json")).get("devices")
    if not isinstance(devices, dict):
        raise RuntimeError("Simulator inventory is unavailable")
    return {device["udid"].lower(): device for group in devices.values() for device in group}


def simulator_name_prefix(run):
    return f"Scratch {run.name.removeprefix('finished-')[:12]} "


def remove_owned_simulators(run):
    for marker in sorted(run.glob("simulator-*")):
        udid = str(UUID(marker.name.removeprefix("simulator-")))
        device = simulator_inventory().get(udid)
        if device is None:
            continue
        if not device["name"].startswith(simulator_name_prefix(run)):
            raise RuntimeError(f"Simulator name no longer matches this job: {udid}")
        if device["state"] != "Shutdown":
            simctl("shutdown", udid.upper())
            if simulator_inventory().get(udid, {}).get("state") != "Shutdown":
                raise RuntimeError(f"Simulator shutdown was not verified: {udid}")
        simctl("delete", udid.upper())
        if udid in simulator_inventory():
            raise RuntimeError(f"Simulator deletion was not verified: {udid}")


def release_history(root, since):
    try:
        check_private_dir(root)
        path = root / ".releases.json"
        if path.is_symlink():
            return []
        rows = json.loads(path.read_bytes())
        return [(at, size) for at, size in rows if type(at) is int and at >= since
                and (size is None or type(size) is int)]
    except (OSError, TypeError, ValueError):
        return []


def log_release(root, size):
    now = int(time.time())
    try:
        with registry(root):
            rows = release_history(root, now - 30 * 86400)
            with NamedTemporaryFile(dir=root, delete=False) as f:
                f.write(json.dumps(rows[-9999:] + [(now, size)]).encode())
            os.replace(f.name, root / ".releases.json")
    except OSError:
        print("Scratch released, measurement unavailable", file=sys.stderr)


def allocation(path):
    try:
        output = subprocess.check_output(["/usr/bin/du", "-sk", str(path)],
                                         stderr=subprocess.DEVNULL, timeout=5)
        return int(output.split()[0]) * 1024
    except (OSError, ValueError, IndexError, subprocess.SubprocessError):
        return None


def collect(root, run):
    with registry(root):
        if not run.exists() or (run / "deferred").exists():
            return
        check_private_dir(run)
        fd = open_lock(run / "lease")
        try:
            # An inherited file descriptor and every joining command keep this lock shared.
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                return
            # Verify AVD shutdown before even renaming its backing directory.
            avd = run / "data" / "avd"
            try:
                check_private_dir(run / "data")
                check_private_dir(avd)
                if any(avd.iterdir()):
                    handles = subprocess.run(["/usr/sbin/lsof", "-nP", "+D", str(avd)],
                                             capture_output=True, timeout=10)
                    if handles.returncode != 1 or handles.stdout or handles.stderr:
                        raise RuntimeError("AVD files may still be in use")
            except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
                (run / "deferred").touch(mode=0o600)
                print(f"Scratch retained at {run}: {error}", file=sys.stderr)
                return
            retired = root / f"finished-{run.name}"
            run.rename(retired)
        finally:
            os.close(fd)

    try:
        remove_owned_simulators(retired)
        if not shutil.rmtree.avoids_symlink_attacks:
            raise RuntimeError("Safe directory removal unavailable")
        size = allocation(retired)
        shutil.rmtree(retired)
        log_release(root, size)
    except (OSError, KeyError, TypeError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        print(f"Scratch retained at {retired}: {error}", file=sys.stderr)


@contextmanager
def lease(root, run_id=None):
    with registry(root):
        if run_id is None:
            run = root / uuid4().hex
            run.mkdir(mode=0o700)
            (run / "data").mkdir(mode=0o700)
            (run / "data" / "avd").mkdir(mode=0o700)
            fd = open_lock(run / "lease", create=True)
        else:
            if RUN_ID.fullmatch(run_id) is None:
                raise ValueError("Use the BUILD_SCRATCH_ID of a running job")
            run = root / run_id
            check_private_dir(run)
            fd = open_lock(run / "lease")
            # Registry serialization keeps a final collector from racing admission.
            try:
                if (run / "deferred").exists():
                    raise ValueError("Deferred scratch needs manual review")
                try:
                    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    pass
                else:
                    raise ValueError("No active owner. Leave orphaned scratch for review")
            except BaseException:
                os.close(fd)
                raise
        try:
            fcntl.flock(fd, fcntl.LOCK_SH)
        except BaseException:
            os.close(fd)
            raise

    try:
        yield run, fd
    finally:
        os.close(fd)
        collect(root, run)


def process_group_alive(pid):
    try:
        os.killpg(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


def execute(run, fd, command):
    data = run / "data"
    env = os.environ.copy()
    env.update(
        BUILD_SCRATCH_ID=run.name,
        BUILD_SCRATCH_DIR=str(data),
        BUILD_SCRATCH_XCODE=str(data / "DerivedData"),
        BUILD_SCRATCH_AVD_HOME=str(data / "avd"),
    )
    check_private_dir(data)
    child = None
    interrupted = None

    def forward(signum, _):
        nonlocal interrupted
        interrupted = signum
        if child is not None:
            try:
                os.killpg(child.pid, signum)
            except ProcessLookupError:
                pass

    previous = {signum: signal.signal(signum, forward) for signum in FORWARDED_SIGNALS}
    try:
        child = subprocess.Popen(command, env=env, start_new_session=True, pass_fds=(fd,))
        if interrupted is not None:
            forward(interrupted, None)
        status = child.wait()
        deadline = time.monotonic() + 2
        while process_group_alive(child.pid) and time.monotonic() < deadline:
            time.sleep(0.05)
        if process_group_alive(child.pid):
            (run / "deferred").touch(mode=0o600)
            print(f"Scratch retained while a job process is alive: {data}", file=sys.stderr)
        if status < 0:
            return 128 - status
        if interrupted is not None and status == 0:
            return 128 + interrupted
        return status
    finally:
        for signum, handler in previous.items():
            signal.signal(signum, handler)


def create_ios(run, name, device_type, runtime):
    # Record only the UUID returned by this creation, never a supplied existing device.
    try:
        udid = str(UUID(simctl("create", simulator_name_prefix(run) + name, device_type, runtime).strip()))
        (run / f"simulator-{udid}").touch(mode=0o600, exist_ok=False)
    except (OSError, ValueError, subprocess.SubprocessError):
        (run / "deferred").touch(mode=0o600)
        print(f"Simulator provisioning left scratch for review: {run / 'data'}", file=sys.stderr)
        raise
    print(udid.upper())


def inventory(root=ROOT):
    """Inspect existing leases without creating a registry or collecting anything."""
    if not root.exists():
        return []
    check_private_dir(root)
    # Serialize lock probes with join and final collection. Do not create files.
    registry_fd = os.open(root / ".registry", os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        fcntl.flock(registry_fd, fcntl.LOCK_SH | fcntl.LOCK_NB)
        return inspect_runs(root)
    finally:
        os.close(registry_fd)


def inspect_runs(root):
    rows = []
    for run in sorted(root.iterdir()):
        if not RUN_ID.fullmatch(run.name.removeprefix("finished-")):
            continue
        state = "review"
        try:
            check_private_dir(run)
            fd = os.open(run / "lease", os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            try:
                if stat.S_ISREG(os.fstat(fd).st_mode):
                    try:
                        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    except BlockingIOError:
                        state = "in use"
            finally:
                os.close(fd)
        except OSError:
            state = "unknown"
        rows.append((run.name, state))
    return rows


def main(root=ROOT):
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    sub.add_parser("run", help="start a job with a fresh scratch directory").add_argument("command", nargs=argparse.REMAINDER)
    join = sub.add_parser("join", help="hold a lease for an existing active job")
    join.add_argument("run_id")
    join.add_argument("command", nargs=argparse.REMAINDER)
    ios = sub.add_parser("create-ios", help="create a disposable simulator during a scratch job")
    ios.add_argument("name")
    ios.add_argument("device_type")
    ios.add_argument("runtime")
    args = parser.parse_args()

    if args.action == "create-ios":
        run_id = os.environ.get("BUILD_SCRATCH_ID")
        if not run_id:
            parser.error("create-ios requires an active scratch job")
        with lease(root, run_id) as (run, _):
            create_ios(run, args.name, args.device_type, args.runtime)
        return 0

    command = args.command
    if command and command[0] == "--":
        command = command[1:]
    if not command:
        parser.error("provide a foreground command after --")
    with lease(root, getattr(args, "run_id", None)) as (run, fd):
        return execute(run, fd, command)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        print(f"build_scratch: {error}", file=sys.stderr)
        sys.exit(1)
