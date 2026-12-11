#!/usr/bin/env bash
set -euo pipefail
module="$(cd "$(dirname "$0")/.." && pwd)"
java="$module/android/src/enabled/java/co/innosage/recorderinterview"
scratch="$(mktemp -d)"
trap 'rm -rf -- "$scratch"' EXIT
javac -d "$scratch" "$java"/{CameraGate,SessionTimeline,InterviewStore,BlackoutSeed}.java \
  "$module/host-tests/"{TimelineTest,InterviewStoreTest,BlackoutSeedTest}.java
java -cp "$scratch" co.innosage.recorderinterview.TimelineTest
java -cp "$scratch" co.innosage.recorderinterview.InterviewStoreTest
java -cp "$scratch" co.innosage.recorderinterview.BlackoutSeedTest
