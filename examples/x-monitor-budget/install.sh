#!/usr/bin/env bash
# Run from the example directory in a trusted Labs Git checkout.
set -euo pipefail
umask 077
if [[ $# != 2 || ! "$1" =~ ^[a-f0-9]{40}$ || "$2" != /* ]]; then
  echo "Usage: bash install.sh REVIEWED_COMMIT ABSOLUTE_PRIVATE_DIRECTORY" >&2
  exit 2
fi
revision=$(git rev-parse --verify "$1^{commit}")
home=$2
release="$home/versions/$revision"
mkdir -p "$home/versions"
if [[ ! -d "$release" ]]; then
  stage=$(mktemp -d "$home/versions/install.XXXXXXXX")
  git -C "$(git rev-parse --show-toplevel)" archive "$revision:examples/x-monitor-budget" | tar -xf - -C "$stage"
  (cd "$stage" && python3 -B -m unittest -q test_monitor &&
    python3 -B monitor.py demo >/dev/null && python3 -B monitor.py demo --native >/dev/null)
  mv "$stage" "$release"
fi
python3 -B -c '
import os, pathlib, sys
home, release = map(pathlib.Path, sys.argv[1:])
if not (release / "monitor.py").is_file() or release.is_symlink():
    raise SystemExit("Invalid release")
current = home / "current"
if current.exists() and not current.is_symlink():
    raise SystemExit("Unmanaged current path")
link = home / (".current-" + str(os.getpid()))
link.symlink_to(release)
os.replace(link, current)
' "$home" "$release"
echo "Selected $revision"
