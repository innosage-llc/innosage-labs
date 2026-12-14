#!/bin/sh
set -eu
cd "$(dirname "$0")"
tmp=$(mktemp -d "${TMPDIR:-/tmp}/recorder-fold-test.XXXXXX")
# Android's org.json contracts in a host JVM. Test-only dependency, never linked or shipped.
jar=${ANDROID_JSON_JAR:-"$tmp/android-json.jar"}
if [ ! -f "$jar" ]; then
    curl -fsSL --max-time 30 https://repo.maven.apache.org/maven2/com/vaadin/external/google/android-json/0.0.20131108.vaadin1/android-json-0.0.20131108.vaadin1.jar -o "$jar"
fi
echo "dfb7bae2f404cfe0b72b4d23944698cb716b7665171812a0a4d0f5926c0fac79  $jar" | shasum -a 256 -c -
javac -J-XX:ActiveProcessorCount=2 -encoding UTF-8 -cp "$jar" -d "$tmp" src/Evidence.java src/Tunnel.java test/Contract.java
java -XX:ActiveProcessorCount=2 -cp "$jar:$tmp" co.innosage.labs.airecorder.mcpdemo.Contract
