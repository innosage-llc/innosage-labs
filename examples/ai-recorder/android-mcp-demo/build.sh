#!/bin/sh
# Standalone, synthetic, debug-only APK. No Gradle, Metro, release keys or production bundle.
set -eu
cd "$(dirname "$0")"
: "${ANDROID_HOME:?Set ANDROID_HOME to the Android SDK}"
tools="$ANDROID_HOME/build-tools/36.0.0"
platform="$ANDROID_HOME/platforms/android-36/android.jar"
out=$(mktemp -d "${TMPDIR:-/tmp}/recorder-fold.XXXXXX")
umask 077
mkdir -p "$out/assets" "$out/classes"
# Never label a modified APK with the unmodified commit hash.
test -z "$(git status --porcelain --untracked-files=all -- .)" || {
    echo "Commit the isolated demo directory before labeling an APK." >&2
    exit 1
}
cp fixture/demo.srt "$out/assets/"
javac -d "$out" fixture/Fixture.java
java -Djava.awt.headless=true -cp "$out" Fixture "$out"
# Intra frames, no reorder/edit lists. Sample N is at N*100 ms. Paused [4.5,7.5) is black.
for item in 0:20 1:10 2:15 3:30 4:15; do
    i=${item%:*}; n=${item#*:}
    while [ "$n" -gt 0 ]; do cat "$out/$i.png"; n=$((n-1)); done
done | ffmpeg -nostdin -loglevel error -f image2pipe -framerate 10 -c:v png -i pipe:0 \
    -c:v libx264 -threads 1 -preset veryfast -pix_fmt yuv420p -profile:v baseline -g 1 -bf 0 \
    -use_editlist 0 -video_track_timescale 1000 -an -map_metadata -1 "$out/assets/demo.mp4"
ffprobe -v error -select_streams v -show_entries packet=pts,flags -of csv=p=0 "$out/assets/demo.mp4" |
    awk -F, '$1 != (NR-1)*100 || $2 !~ /K/ { bad=1 } END { exit (bad || NR != 90) }'
"$tools/aapt2" link --manifest AndroidManifest.xml -I "$platform" -A "$out/assets" -0 mp4 -o "$out/base.apk"
javac -J-XX:ActiveProcessorCount=2 -encoding UTF-8 -source 8 -target 8 -bootclasspath "$platform:$tools/core-lambda-stubs.jar" -d "$out/classes" src/*.java
jar cf "$out/app.jar" -C "$out/classes" .
"$tools/d8" --lib "$platform" --min-api 29 --thread-count 1 --output "$out" "$out/app.jar"
(cd "$out" && zip -q -0 base.apk classes.dex)
"$tools/zipalign" -f 4 "$out/base.apk" "$out/aligned.apk"
apk="$out/AI-Recorder-MCP-Demo-$(git rev-parse --short=12 HEAD)-debug.apk"
# Ephemeral self-signed demo keystore, intentionally unrelated to any distribution identity.
keytool -genkeypair -keystore "$out/debug.p12" -alias demo -storepass android -keypass android \
    -keyalg RSA -keysize 2048 -validity 30 -dname "CN=Synthetic Recorder Demo"
"$tools/apksigner" sign --ks "$out/debug.p12" --ks-pass pass:android --out "$apk" "$out/aligned.apk"
"$tools/apksigner" verify --verbose "$apk"
shasum -a 256 "$apk"
