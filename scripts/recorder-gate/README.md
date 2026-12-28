# Local AI Recorder startup gate

Refs https://github.com/innosage-llc/innosage-labs/issues/85 (#86–#90).

All CI, builds and startup observations run on the local Mac. GitHub supplies PR/ref metadata and receives one ordinary, expected-head merge request only after the gates pass. No Actions, cloud CI/build, remote status publisher, native auto-merge, admin override or branch-protection changes are used. Direct web merges are outside this local policy boundary.

**Implementation checkpoint, not runtime qualification:** offline fixtures, product typecheck/tests, Web export, Swift typecheck and generated Xcode test-target inspection have been exercised. Actual Android/iOS/Web startup green/red observations, screenshots and a first Founder preview are still NOT RUN. Do not merge this implementation until those results and independent exact-head review are available.

## Android GitHub Camera check

For the two GitHub IDs only, `:app:assembleRelease` checks the unsigned APK
after packaging and before signing. The Expo app config installs the hook in
the app build file, not in the camera module. In a disposable release rehearsal,
exclude `innosage-recorder-interview` from Android Expo autolinking and keep
the correct Preview ID: the packaged APK must still run and fail
`:app:verifyGitHubCamera` before the publisher can copy it.
A missing camera permission, required camera
hardware, missing native bridge, wrong ID, changed minimum SDK or unsafe sharing
provider fails the build. This does not require signing keys or a phone.
With Python 3, `JAVA_HOME` and `ANDROID_HOME` (including `cmdline-tools/latest`)
set, run the fixtures or check both downloaded APKs from the Labs root:

```sh
python3 -IB -m unittest discover -s scripts/recorder-gate -p test_github_camera.py
python3 -IB scripts/recorder-gate/github_camera.py co.innosage.labs.airecorder.preview ai-recorder-preview-arm64.apk
python3 -IB scripts/recorder-gate/github_camera.py co.innosage.labs.airecorder.github ai-recorder-release-arm64.apk
```

The Gradle check reads the configured application ID; it cannot know which
lane the publisher intended. Before signing, the publisher must separately
read each unsigned file’s manifest and compare it with the fixed output map
(`preview.apk` → `co.innosage.labs.airecorder.preview`, `github.apk` →
`co.innosage.labs.airecorder.github`). Test a failed first rewrite with the
stock Play ID and a failed second rewrite with Preview in the Release slot.
Both must fail independently of Gradle. Recheck identity after signing.

This is a packaging guard, not a signature check or substitute for testing
[Add camera → pause/resume → save → Library](../../examples/ai-recorder/docs/interview-camera/README.md)
on Android 10 or later. Play, non-GitHub builds, and iOS are not selected.

## Record tab camera controls: first visible frame

The normal accessibility check waits for idle, so it cannot catch a native button
that moves on its first frame. For changes to the Record home or compact button
host, use a fresh **portrait, camera-enabled internal** iPhone Simulator build.
Enable `RECORDER_IOS_INTERNAL_TESTFLIGHT=1` before prebuilding; use the gate’s
[existing simulator setup](platform.mjs) to add `StartupGateUITests` to the generated
project. Run `xcodebuild build-for-testing` for the Release scheme configuration.
On that booted simulator, with the resulting `.xctestrun` file, run from the Labs root:

```sh
python3 -m venv /tmp/recorder-frame-qa
/tmp/recorder-frame-qa/bin/pip install opencv-python-headless
PYTHON=/tmp/recorder-frame-qa/bin/python scripts/recorder-gate/check-ios-camera-tab.sh \
  "$SIMULATOR_UDID" "$XCTESTRUN" "$NEW_OUTPUT_DIR"
```

This optional host-side check needs no camera permission, recordings, server or
network once installed. XCTest alternates Library and Settings → Record six
times and checks native hit bounds. The companion check finds the red shutter
and matched button artwork using the **same run’s** settled screenshot and
checks each recorded frame while the shutter is visible, including the first.
It fails if the button is missing or its offset exceeds 1 pt in either axis.
Inspect `entry.mov`, `test.log`, and the exported screenshot in the output
directory. Repeat in dark mode and larger Dynamic Type; do not use a screenshot
from one configuration as the reference for another.

**Android:** use the same OpenCV environment, a disposable portrait AVD with the
camera-enabled GitHub or verification APK installed and `adb` on PATH:
```sh
/tmp/recorder-frame-qa/bin/python scripts/recorder-gate/check-android-camera-tab.py \
  "$EMULATOR_SERIAL" co.innosage.labs.airecorder.github "$NEW_OUTPUT_DIR"
```
The test captures the device’s own screen, uses UIAutomator bounds rather than
hard-coded taps, and normalizes pixels by Android density. Pixel matching checks
the visible button, not merely the final accessibility bounds.

**Web:** the corresponding entry is **Screen + camera** on desktop or **Preview
camera** on mobile, not the native Add camera pill. In `examples/ai-recorder`,
serve a local Release export and run:
```sh
node scripts/verify-record-camera-tab.web.mjs http://127.0.0.1:5300
```
Chrome checks first-to-settled geometry for a cold entry and the same six warm
returns at desktop and mobile viewports. Set `BROWSER=webkit` to test the same
journey in Playwright WebKit. No capture permission is needed.

## Library Import

For changes to the Recorder entry points, UI, Import logic, adapters, dependencies
or fixtures selected by [recorderImpact](core.mjs), including changes confined
to the Import drivers, the aggregate runs the
[Library journey](import-test/observe.mjs) on each startup artifact. The
[Recorder guide](../../examples/ai-recorder/docs/platform-parity.md) owns the
expected outcome. The ordinary candidate command below runs both stages.
Single-platform startup diagnostics alone leave the journey unverified.

Use a fresh, task-owned Android emulator with an empty Library, SDK platform
35, build tools 36.0.0 and local FFmpeg on PATH. The test installs a locally signed helper
to simulate a failed save, removes it and its Downloads fixtures, and restores
the emulator’s airplane mode. It checks that Android has no default network
before a cold launch and after playback. The successful recording remains for inspection.
Use a fresh emulator for a new run. The generated iOS Simulator build blocks
Recorder HTTP requests during the Import tests and checks the block with a
local sentinel. Chromium loads the app shell from loopback, blocks external
requests and disables networking for playback after reopening. It also checks
autoplay denial and cancellation with a recording open in the wide layout.

Inspect each platform’s `result.json` under `libraryImport`. The aggregate and
merge controller check revision, artifact, original audio digest, identity and
completed cases. Keep the build evidence with the change.

The same pickers also import the synthetic MOV and fragmented MP4. Inspect
the saved movie start and duration in each local store, then check that the
original M4A is still unchanged. On Android, decode the synthetic derivatives
as raw AAC without container edits or shortened packet durations. The old
MOV offset (1,936 ms) plus its three original cues must exactly match the
new offset plus the saved cues: 2,250, 3,250 and 4,250 ms. The Apple fixture
must retain all three cues within 1 ms of 300, 1,300 and 2,300 ms; the
partial head and tail controls must decode to silence, even outside playback.
Only the four named test derivatives are read from the empty gate emulator.

### Focused iOS Smaller video checks

Run these [UI tests](LibraryImportTests.swift) individually in the internal
camera-enabled Simulator build. The ordinary audio gate has no such movies.
Use a fresh Library for each case, import only the named fixture, and run
`-only-testing:StartupGateUITests/LibraryImportTests/<test name>`.
A missing fixture skips the test. Check that each selected test ran with zero skips.

Generate the inputs locally with FFmpeg. These HEVC rates straddle the
Balanced and Smaller file outcomes on the iOS 27.2 arm64 Simulator.
Other encoders and devices can produce different byte counts.

```sh
for crf in 39 31; do
  name=LabsCompact
  if [ "$crf" = 31 ]; then name=LabsPreset; fi
  ffmpeg -f lavfi -i testsrc2=s=640x360:r=30:d=6 \
    -f lavfi -i sine=frequency=510:sample_rate=48000:duration=6 \
    -c:v libx265 -crf "$crf" -preset fast -pix_fmt yuv420p \
    -x265-params log-level=error:pools=4 -tag:v hvc1 -c:a aac -b:a 96k "$name.mp4"
done
ffmpeg -f lavfi -i testsrc2=s=1280x720:r=30:d=20 -c:v libx264 -b:v 14M LabsCancel.mp4
```

- `testNoSmallerCopyAlert` uses LabsCompact.mp4. Check dismissal, background
  and return, the lowest setting and the original alone in Library.
- `testSmallerFileAfterNoReduction` uses LabsPreset.mp4. Explicitly change
  the setting, create one copy, then relaunch and play it.
- `testCancelSmallerVideo` uses LabsCancel.mp4. Cancel without an alert or a copy.

## Candidate and commands

Use Node 24 and the existing installed Xcode, CocoaPods, Android SDK/JDK and Google Chrome. This code never installs a toolchain, downloads a browser, grants microphone access, chooses a phone, signs for distribution or requests a provider. `npm ci` and Gradle are offline; missing cached inputs fail. CocoaPods uses the existing local installation with no repo update; missing pods may still need registry access and must fail under any existing network denial.

From the Labs root, prepare a manifest for an explicit same-repository PR targeting main (drafts can be tested):

```sh
node scripts/auto-merge-ci.mjs --repo innosage-llc/innosage-labs --pr <PR> --head <40-char-PR-head> --base <40-char-current-main> --prepare /tmp/labs-candidate.json
```

Preparation requires a clean checkout at that PR head. It verifies GitHub's PR/current-main identities, fetches into this repository, and uses Git's real merge-tree result. Conflicts fail. The deterministic local integration commit has exactly `[current-main, PR-head]` as parents. It is a local test commit, not a published PR head or an actual merge. No old green receipt is imported or reused. Reconcile the PR if base changes the gate scripts, or if head/base advances; prepare and review the updated candidate.

Run the local checks without merging.

```sh
node scripts/recorder-gate/run.mjs --candidate /tmp/labs-candidate.json --output /tmp/labs-gate-new-run --android emulator-5554 --ios-runtime com.apple.CoreSimulator.SimRuntime.iOS-27-2
```

Supply the installed iOS runtime identifier. Android requires an explicitly
selected emulator created for the task with an AVD name beginning `labs85-`.
The iOS launcher creates a fresh task-named Simulator and records its UUID
in `simulator.json` before booting. On success and handled failure it saves
test evidence, then shuts down and deletes that exact device once test
process exit is verified. Pass `--keep-ios-simulator true` to the local run or
single-platform diagnostic to retain it for debugging. The gate clears Xcode
intermediates, indexes, and compiler caches after verified test process exit.
It keeps the built app, test products, logs, and `.xcresult` bundles in the
evidence directory. Check `result.json` for the cleanup outcomes. A hard
interruption can leave the recorded device for a subsequent manual review.

For repeated **positive cold app launches** of a single build, run one diagnostic
from a clean prepared candidate with Recorder dependencies installed. In a
managed scratch job DerivedData uses the lease and build products are copied
to durable evidence before release.

```sh
node scripts/recorder-gate/platform.mjs --platform ios --source "$SOURCE" \
  --candidate "$CANDIDATE" --output "$NEW_OUTPUT" \
  --ios-runtime com.apple.CoreSimulator.SimRuntime.iOS-27-2 --ios-startup-samples 2
```

Each of the 1–10 requested launches must pass. The first has a fresh simulator
and install. Later samples terminate and relaunch the same app before Settings
or Import changes state. Each has its own monitor, screenshot and XCTest result
in `startup-2/`, etc. A failure stops the sequence. Use separate jobs for fresh
installs, different runtimes or controlled faults. The merge gate still takes
one fresh startup sample.

The gate builds once for the generic Simulator destination and the host
architecture. It builds the locked React Native core and Expo modules from
source for this job to avoid mixing precompiled Expo binaries with a source
fallback. It checks for a missing dynamic React framework before installation.
Only an admitted UUID is used for installation and tests. Build failures
stop the run without a replacement or a second build.

After bootstatus, the [shared probe](../ios_boot.py) allows 45 seconds from
boot for delayed crash reports, including time spent building. It checks that
launchd responds on the exact UUID. An idle PosterBoard is normal. A PosterBoard
crash report matching both the device coalition and boot interval permits one
replacement before installation, with verified teardown and a fresh space check.
The scratch job shares this single allowance with Weekend. A boot command
failure polls for matching reports through the remainder of that same window
even if launchd is unavailable, with a final scan at the deadline. An unconfirmed
failure stops the gate. Retained simulators are never replaced. A second or
late crash stops the gate, including at the final check after the last test.
See `simulator.json` for each attempt, check and cleanup. Original reports stay
in DiagnosticReports. Missing or very late reports can escape detection.

Below 40 GB available on the startup disk, the iOS launcher pauses before
creating a device. An up-to-date is-clean-my-mac installation supplies a
read-only report within one minute. Review `urgent-disk-triage.md` in the run
output and approve specific removals separately. Update is-clean-my-mac if
the report is unavailable. Missing tools, targets, monitoring, or evidence
fail closed.

For the known Homebrew toolchain, set existing tool locations in the invoking environment, without changing system settings:

```sh
export PATH="/opt/homebrew/opt/node@24/bin:$PATH"
export ANDROID_HOME=/opt/homebrew/share/android-commandlinetools
export JAVA_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:$PATH"
# If Gradle cannot discover the already installed JDK 17 required by its plugin:
export LABS85_JAVA_TOOLCHAINS="/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home,$JAVA_HOME"
```

If system Ruby cannot load `xcodeproj`, use the Ruby/gem environment of the already installed CocoaPods. `LABS85_RUBY` chooses that existing Ruby executable; `GEM_HOME` remains its ordinary installed gem directory. Do not install gems or change permissions to silence a preflight failure. Record the actual versions. Offline gate fixtures also exercise the generated XCTest project through this Ruby environment. `LABS85_PYTHON` can select the existing test environment for Recorder server changes.

The merge entry point additionally requires the independently produced review receipt:

```sh
node scripts/auto-merge-ci.mjs --repo innosage-llc/innosage-labs --pr <PR> --head <head> --base <base> --candidate /tmp/labs-candidate.json --review /tmp/labs-review.json --output /tmp/labs-merge-new-run --android emulator-5554 --ios-runtime <installed-runtime>
```

The review receipt contains `candidate` copied exactly from the prepared manifest, `decision: "PASS"`, `role: "independent-reviewer"`, the exact resolved Sol `model`, `effort: "high"`, and SHA-256 `catalog_sha256` / `report_sha256`. The accountable V5 lead must obtain and preserve the fresh complete same-host catalog, exact route and bounded read-only independent report on that tested integration revision, not author the review themselves. The parser checks binding/completeness; it is not an authentication or model-attestation service. Keep actual review evidence with the local receipt. Repository-required human approvals and platform protections remain mandatory. Draft PRs are rejected by the merge entry point.

The controller creates a clean detached task worktree, runs applicable local CI first, then all affected startup gates. Before merge it verifies the tested revision and tree, attempts to release the detached worktree, and rechecks the initiating checkout and current PR head/base. The final request is `PUT repos/innosage-llc/innosage-labs/pulls/<PR>/merge`, with `sha=<expected PR head>` and `merge_method=squash`. Observed base drift aborts. GitHub's ordinary API provides an atomic expected-head check, not an atomic expected-base parameter; the immediately preceding base read does not eliminate that API race. No actual merge may be used as a test.

## Gate behavior and evidence

- Android builds an embedded-JS Release APK for the selected emulator ABI, checks the embedded entry, installs it, force-stops and invokes the normal launcher Activity. A logcat marker confirms monitoring before launch. Marker writes repeat until the actual stream echoes one, within a single five-second deadline, so a reader attaching after the first write does not lose the handshake; missing/exited monitors and late writes still fail before launch. PID/start-time identity, foreground Activity, fatal logs and accessibility-labelled Record controls are sampled. UIAutomator snapshots have a bounded 4-second maximum coverage gap; a slow/stalled probe fails. Observation commands are asynchronous and cancelled by the enclosing deadline; a separate post-completion wall-clock check also rejects synchronous timeout races. Library/Record navigation and a final ready control prove responsiveness. No Start tap occurs.
- iOS generates only ignored native project/test files, builds the Simulator Release app and UI-test bundle, checks `main.jsbundle`, installs and launches the normal bundle ID. Scoped logging begins before launch. The host uses Darwin `CLOCK_UPTIME_RAW` to match XCTest's system uptime, not a Python process-relative timestamp. An attached XCTest requires successful accessibility samples of the actual SwiftUI Record control/foreground state across five monotonic seconds. Query duration and completed-sample gaps are capped at 1.5 seconds; a runner pause or stalled query fails, and a successful query must complete the window. The host independently validates the retained sample timeline, navigates Library/Record and retains a screenshot attachment. The external driver independently checks original PID continuity and fatal logs. Xcode test output/deadlines/cleanup are bounded; missing observation markers fail.
- Web exports production files, freezes the hashed export in memory, and serves only loopback. Clean Chromium has crash/error/rejection/resource listeners installed before navigation. External requests are blocked, no microphone permission is granted, readiness is bounded to 30 seconds including navigation, and the actual shared Record screen must remain present for five monotonic seconds. Library/Record navigation and final instance/focus/control checks establish responsiveness. Desktop and 390px screenshots are hashed. A browser timeout, white/splash page or missing entry fails.

Each fresh output directory retains platform `result.json`, complete artifact-file SHA-256 manifest, input hashes, command/exit/signal/duration logs, target/runtime, observation and PNG digests. The tested APK is saved as `android/app-release.apk`, and the Web export stays under `web/export`. The aggregate writes `startup-gate.json`; the local command writes `local-gate.json`; merge invocation writes `merge-gate.json`. No PASS is produced for missing platform results or interrupted commands. Raw logs/device UUIDs stay local and must be redacted before sharing. A synthetic fixture PASS is not a live result.

Both commands write `workspace.json` with the exact temporary checkout path and
cleanup outcome. They release the checkout after a completed run or a handled
failure. An unverified process exit defers cleanup and leaves the checkout for
inspection. A dirty or locked checkout is also left for review. An APK
created or changed before a handled build failure stays with that run's evidence.
The receipts report cleanup failures separately from test results. After a hard
interruption, use the recorded path to check ownership, Git status, and active
processes before removing the exact detached worktree.

For ad hoc native checks and archive preparation, use a disposable build job
and a job-specific DerivedData path. A workstation with `with-build-scratch`
can hold the build and emulator under the same lease. Save signed archives,
APKs, `.xcresult` bundles, and test evidence outside disposable build output.
Release the archive preparation checkout and its dependency copies once the
archive and evidence are verified. Preserve shared toolchain caches and
active project worktrees.

Local CI selects product checks by example folder. Changes under
`examples/ai-recorder/` run Recorder's local tests, gate fixtures, and
all three startup checks. Changes to the iOS startup drivers, runtime Swift
tests or shared boot probe also run this matrix. The shared probe additionally
selects Weekend acceptance. Edits to the merge controller or other gate files
run the standalone gate tests. Several changed example folders each
run their applicable suite. Both sides of a rename and the original path
of a deletion count for selection. Unregistered examples block the merge
until their checks are registered.

The registry includes Recorder typecheck, unit, and helper tests, changed
Recorder server tests, Studio tests and typecheck, CMO checks, and Python
suites for is-clean-my-mac, is-photo-curator and the Tibo generator. The former Mole Disk
Watch path forwards users to is-clean-my-mac and runs that same suite.
Register new example folders and their checks before merging. Git diff
checks are required for every candidate.
Failed CI preserves stdout, stderr, exit status or signal, and duration in
`applicable-ci.json` and the controller receipt. Optional GitHub checks
cannot stand in for the local checks.

## Red controls and preview

To prepare an exact candidate checkout for red controls, run the local gate
with `--keep-source true` and use the `source` path in `workspace.json`.
After the diagnostics finish, verify that the checkout and its processes are
idle, then remove that exact checkout with `git worktree remove`. The
single-platform commands are:

```sh
node scripts/recorder-gate/platform.mjs --platform android --source <retained-candidate-source> --candidate /tmp/labs-candidate.json --output /tmp/android-red-new --android emulator-5554 --fault terminate
node scripts/recorder-gate/platform.mjs --platform ios --source <retained-candidate-source> --candidate /tmp/labs-candidate.json --output /tmp/ios-red-new --ios-runtime <runtime> --fault terminate
node scripts/recorder-gate/platform.mjs --platform web --source <retained-candidate-source> --candidate /tmp/labs-candidate.json --output /tmp/web-red-new --fault missing-entry
```

Termination is scheduled within the ready observation window. Web returns HTTP 200 for the real index but intercepts the entry script with HTTP 404. A valid red-control receipt must be nonzero/FAIL **and** `fault.applied: true`; a generic missing-target failure is not proof of an injected red control. The merge path accepts no fault/skip options and always runs fresh positive checks.

For the first human preview, after a successful Web receipt:

```sh
node scripts/recorder-gate/preview.mjs --receipt /tmp/labs-gate-new-run/web/result.json
```

This serves the identical digest-pinned export on loopback and prints tested revision/digest/URL. Stop with Ctrl-C. It creates no public exposure. Any remotely accessible preview requires separate applicable authorization. Startup covers Record, Library and Settings. For browser meeting capture and the separate Library-to-transcript check, use the Recorder Web release guide. The genuine shared app and state are used, with platform adapters and existing theme/labels; there is no readiness-only substitute app.

Run offline regression/spy fixtures with `node --test scripts/recorder-gate/gate.test.mjs`. They call the actual CLI controller with in-memory synthetic dependencies; production CLI has no fixture/skip hook. No test makes a real merge request.
