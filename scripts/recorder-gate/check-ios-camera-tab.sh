#!/usr/bin/env bash
# Focused local visual regression, from a camera-enabled Simulator build-for-testing.
set -euo pipefail
if [[ $# != 3 ]]; then
  echo "Usage: $0 SIMULATOR_UDID PATH.xctestrun NEW_OUTPUT_DIR" >&2
  exit 2
fi
udid=$1; run=$2; out=$3
here=$(cd "$(dirname "$0")" && pwd)
python=${PYTHON:-python3}
"$python" -c 'import cv2' # Fail before starting the simulator recording.
test -f "$run"
mkdir "$out"
xcrun simctl io "$udid" recordVideo --codec=h264 "$out/entry.mov" >"$out/record.log" 2>&1 &
recorder=$!
stop_video() { kill -INT "$recorder" 2>/dev/null || true; wait "$recorder" || true; }
trap stop_video EXIT
NSUnbufferedIO=YES xcodebuild test-without-building -xctestrun "$run" -destination "id=$udid" \
  -parallel-testing-enabled NO -only-testing:StartupGateUITests/StartupGateTests/testRecordTabCameraEntries \
  -resultBundlePath "$out/test.xcresult" >"$out/test.log" 2>&1
stop_video
trap - EXIT
xcrun xcresulttool export attachments --path "$out/test.xcresult" --output-path "$out/attachments" --filter 'Settled*'
reference=$(find "$out/attachments" -type f \( -iname '*.png' -o -iname '*.jpg' -o -iname '*.jpeg' \) -print -quit)
"$python" "$here/check-camera-tab-frames.py" "$out/entry.mov" "$reference" "$out/test.log"
