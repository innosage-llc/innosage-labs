#!/bin/bash
# Install the immutable input bundles from the upstream Swift Package manifests.
set -euo pipefail
module="$(cd "$(dirname "$0")/../modules/recorder-voice" && pwd)"
: "${RECORDER_LOCAL_VOICE_ASSETS:?Set the directory containing the pinned CAM++ model}"
dest="$module/vendor"
mkdir -p "$dest"
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
install_framework() {
  local filename=$1 url=$2 digest=$3
  local zip="$temp/$filename.zip"
  curl --fail --location --silent --show-error --retry 2 "$url" --output "$zip"
  echo "$digest  $zip" | shasum -a 256 -c -
  unzip -qo "$zip" -d "$temp"
  if [ "$filename" = sherpa ]; then
    ditto "$temp/sherpa-onnx.xcframework" "$dest/SherpaOnnxC.xcframework"
  else
    ditto "$temp/onnxruntime.xcframework" "$dest/onnxruntime.xcframework"
  fi
}
model="$RECORDER_LOCAL_VOICE_ASSETS/campplus.onnx"
echo "e6af4d4c444f3dab01d991bb9b7d5af98eb979e329f6c8880a19d5553561ed25  $model" | shasum -a 256 -c -
install_framework sherpa https://github.com/k2-fsa/sherpa-onnx/releases/download/xcframework/sherpa-onnx-v2.0.3-ios-static.xcframework.zip 36603efc0908a18a3b4b5ec1a81a15accddbe9948720bf4d931ee14506f42481
install_framework ort https://github.com/csukuangfj/onnxruntime-libs/releases/download/v1.28.2/onnxruntime-ios-static-xcframework-1.28.2.xcframework.zip 2c2299acbb461d26d4bac4bc85985d40e7c7177ed6072703ae0846d88b0b4599
cp "$model" "$dest/"
