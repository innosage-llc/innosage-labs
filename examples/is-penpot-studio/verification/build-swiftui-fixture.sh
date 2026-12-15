#!/bin/bash
set -euo pipefail

if [[ $# != 2 || $1 != *.app ]]; then
  echo 'Usage: bash build-swiftui-fixture.sh <new-app-directory.app> initial|refresh' >&2
  exit 1
fi

snapshot_app=$1
snapshot_flags=()
case "$2" in
  initial) snapshot_build=1 ;;
  refresh) snapshot_build=2; snapshot_flags=(-D STUDIO_REFRESH) ;;
  *) echo 'Choose initial or refresh.' >&2; exit 1 ;;
esac

snapshot_here="$(cd "$(dirname "$0")" && pwd)"
snapshot_sdk="$(xcrun --sdk iphonesimulator --show-sdk-path)"
snapshot_arch="$(uname -m)"
mkdir "$snapshot_app"
xcrun --sdk iphonesimulator swiftc -parse-as-library -O \
  -target "$snapshot_arch-apple-ios17.0-simulator" -sdk "$snapshot_sdk" \
  ${snapshot_flags[@]+"${snapshot_flags[@]}"} \
  "$snapshot_here/SwiftUICaptureFixture.swift" -o "$snapshot_app/FieldNotes"

cat > "$snapshot_app/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key><string>FieldNotes</string>
  <key>CFBundleIdentifier</key><string>co.innosage.studio.fixture.fieldnotes</string>
  <key>CFBundleName</key><string>Field Notes</string>
  <key>CFBundleDisplayName</key><string>Field Notes</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>$snapshot_build</string>
  <key>CFBundleSupportedPlatforms</key><array><string>iPhoneSimulator</string></array>
  <key>MinimumOSVersion</key><string>17.0</string>
  <key>UILaunchScreen</key><dict/>
  <key>UIDeviceFamily</key><array><integer>1</integer><integer>2</integer></array>
</dict>
</plist>
PLIST
codesign --force --sign - "$snapshot_app"
