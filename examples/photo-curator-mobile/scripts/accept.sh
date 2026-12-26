#!/bin/bash
# Foreground, synthetic, no live-provider flag. A parent build lease covers all children.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
helper="$HOME/.local/bin/with-build-scratch"
if [[ -x "$helper" && -z "${BUILD_SCRATCH_ID:-}" ]]; then
    exec "$helper" run -- bash scripts/accept.sh "$@"
fi
unset OPENAI_API_KEY CODEX_API_KEY PHOTO_CURATOR_TEST_API_KEY
export PYTHONDONTWRITEBYTECODE=1
exec python3 -B scripts/accept.py "$@"
