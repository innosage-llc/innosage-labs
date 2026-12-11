#!/usr/bin/env bash
set -euo pipefail
module="$(cd "$(dirname "$0")/.." && pwd)"
java="$module/android/src/enabled/java/co/innosage/recorderinterview"
scratch="$(mktemp -d)"
trap 'rm -rf -- "$scratch"' EXIT
javac -d "$scratch" "$java"/{CameraGate,SessionTimeline}.java "$module/host-tests/TimelineTest.java"
java -cp "$scratch" co.innosage.recorderinterview.TimelineTest
