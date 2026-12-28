#!/usr/bin/env bash
# Run from the example directory in a trusted Labs Git checkout.
set -euo pipefail
umask 077
mode=select
if [[ $# == 3 && $1 == --stage-only ]]; then
  mode=stage
  shift
fi
if [[ $# != 2 || ! "$1" =~ ^[a-f0-9]{40}$ || "$2" != /* ]]; then
  echo "Usage: bash install.sh [--stage-only] REVIEWED_COMMIT ABSOLUTE_PRIVATE_DIRECTORY" >&2
  exit 2
fi
revision=$(git rev-parse --verify "$1^{commit}")
home=$2
release="$home/versions/$revision"
if [[ -L "$home" || -L "$home/versions" || -L "$release" ]]; then
  echo "Refusing a linked installation directory" >&2
  exit 2
fi
mkdir -p "$home/versions"
if [[ ! -d "$release" ]]; then
  stage=$(mktemp -d "$home/versions/install.XXXXXXXX")
  git -C "$(git rev-parse --show-toplevel)" archive "$revision:examples/x-monitor-budget" | tar -xf - -C "$stage"
  (cd "$stage" && python3 -B -m unittest -q test_monitor &&
    python3 -B monitor.py demo >/dev/null && python3 -B monitor.py demo --native >/dev/null)
  mv "$stage" "$release"
fi
python3 -B -c '
import os, pathlib, subprocess, sys
home, release = map(pathlib.Path, sys.argv[1:3])
if any(p.stat().st_uid != os.getuid() or p.stat().st_mode & 0o077 for p in (home, release.parent, release)):
    raise SystemExit("Need private, owner-only directories")
if not (release / "monitor.py").is_file() or release.is_symlink():
    raise SystemExit("Invalid release")
# Recheck the files even on rollback or when reselecting a staged version.
tree = release.name + ":examples/x-monitor-budget"
names = subprocess.check_output(["git", "ls-tree", "--full-tree", "-z", "--name-only", tree]).decode().split("\0")[:-1]
if set(names) != {p.name for p in release.iterdir()}:
    raise SystemExit("Unexpected release contents")
for name in names:
    path = release / name
    if path.is_symlink() or not path.is_file() or path.read_bytes() != subprocess.check_output(
            ["git", "show", tree + "/" + name]):
        raise SystemExit("Release differs from the reviewed commit")
if sys.argv[3] == "stage":
    print("Staged", release.name)
    sys.exit(0)
current = home / "current"
if current.exists() and not current.is_symlink():
    raise SystemExit("Unmanaged current path")
link = home / (".current-" + str(os.getpid()))
link.symlink_to(release)
os.replace(link, current)
print("Selected", release.name)
' "$home" "$release" "$mode"
