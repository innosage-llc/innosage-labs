# Verify the weekend

Run all commands below from `examples/photo-curator-mobile` with the
[demo environment](README.md#try-the-free-demo) active. Use an unchanged
Labs checkout including v2.1. [Issue #379](https://github.com/innosage-llc/innosage-labs/issues/379)
tracks reviewed revisions and the separate result on merged main.

## One local gate

Tested tools on Apple silicon include Xcode 27.3, an iOS 27.2 Simulator
runtime with compact and Pro Max devices, Python 3.14.7, the pinned
[requirements](backend/requirements.txt), FFmpeg and FFprobe 9, Node 24,
Chrome and Playwright 1.66.1. Use Docker with Linux containers. The Linux
smoke uses the [pinned Alpine image](backend/README.md#linux-container-smoke).
Keep 40 GiB free before each device. Install missing dependencies before
going offline. A first container build needs public image and package access.

If Playwright is absent, install it in a dedicated directory outside Labs.
Use Chrome or install Chromium for Playwright.

```sh
checks="$(mktemp -d)"
npm install --prefix "$checks" --no-save playwright@1.66.1
export PLAYWRIGHT_MODULE="$checks/node_modules/playwright"
```

Choose an unused path on durable private storage. The command also works
without arguments and creates a unique directory in `~/PhotoCuratorChecks`.
The [Labs local check](../../scripts/recorder-gate/local-ci.mjs) uses the
same entry point for this example.

```sh
~/.local/bin/with-build-scratch run -- bash scripts/accept.sh --evidence "$HOME/PhotoCuratorChecks/$(uuidgen)" --offline-dependencies "$CACHED_RUNTIME_IMAGE_ID"
```

- For offline Docker builds supply a trusted immutable cached runtime image
  ID with the same pinned Python layers. The gate copies only site-packages,
  runs both Dockerfiles with networking disabled and checks the pinned
  requirements. Omitting this argument permits the normal package build.
- The script clears provider credentials for its children. No API key,
  billed inference, consumer login or real media is needed. Ignore results
  with a nonzero exit, `dirty: true`, an unexpected revision or a result
  other than `local automation passed`. A partial `--core-only` run is for
  development. It omits the native app and v2.1 regression gate.
- Read `summary.json`, the five comparison JSON files, `desktop-health.json`
  and each `ios/<size>/` receipt, test count and walkthrough captures. Both
  configured sizes must include hosted.json and eleven hosted captures.
  The hosted test starts without Photos permission, grants it through the
  system sheet and checks that both first-row choices are visible and
  accessible without scrolling. It selects similar photos while verification runs and checks
  Analyze, shortlist, comparison, swap and relaunch. It waits for a loaded
  system share action without sending and
  checks the file handed to UIKit against the generated a002 JPEG by
  name, count and SHA-256. Only the simulator fixture records a digest. Check both the replay journey and the separate scripted AI decline, including disabled start, cancellation and revocation.
  Compare the revision with `git rev-parse HEAD`. Private Xcode result
  bundles stay in a separate sibling directory ending in `-private`. Keep
  them local. Review captures before sharing any evidence.
- Run in the foreground until teardown. On Macs with the build scratch
  helper installed, the command enters a lease automatically, joins the
  parallel regression checks and keeps the simulator lease through capture
  and shutdown. See [native checks](ios/README.md#native-gates) for the
  individual invocations. The Docker check removes its own temporary tags.
- For a failure, use the first failing suite below to isolate the problem.
  Check installed simulator device types and free space for a provisioning
  error. Check Docker availability, image cache and package access for a
  failed build. Never substitute a missing test with a simulated success.

## What the checks establish

| Reproduce | Expected observation |
| --- | --- |
| `python -B -m unittest discover -s tests -v` | Pinned inputs, schema and completion mutations, media sanitization, matched SDK comparison, hostile text, forced compaction and phone receipt checks |
| `python -B -m unittest discover -s backend -v` | Pairing and authorization, media limits, consent, expiry, delete, restart, measured and unknown usage, SDK response validation, timeout and cleanup |
| `python -B -m backend.smoke` | Real CLI startup, health, QR consumption, accepted preview, restart, export, delete and revoke. The container repeats this with networking disabled. |
| `python -B -m fixtures.reference` | v2.1 preview generation, original hashes, membership, judgments, coverage and timed highlight |
| `python -B -m fixtures.trial` | Pinned HTTPS with non-loopback DNS and sockets denied in both Python peers. Counts accepted bytes independently, interrupts an upload, replaces a pick and restarts the server. Includes sound off, sound on and scale. |
| `python -B -m backend.sdk_smoke` | Official SDK and private App Server, three actual JPEG previews and one requested detail, new thread, scripted Responses stream |
| `python -B -m fixtures.codex_replay` | Phone-like HTTPS client, actual private SDK, scripted Responses endpoint, four review turns including a crop-capable detail request and a timed clip |
| `python ios/verify.py --device compact --hosted-configured --hosted-journey-only --hosted-accessibility` | First Photos permission, simulated verification, selection, interruption, correction, share verification and deletion at maximum text, dark appearance and increased contrast |
| `python ios/verify.py --device compact --case small` | Native Release build, Debug tests, generated Photos imports, paired touch journey, relaunch and share sheet on a disposable iPhone |
| `python ios/verify.py --device large --case scale` | Same checks with 100 photos including the Live Photo and ten videos. Use fresh output paths as documented in the iOS guide. |

From `../is-photo-curator-v2.1`, reproduce the existing regression checks
with `python3 -B -m unittest discover -s tests -v` and
`python3 -B scripts/run_promise_health.py --include-ui --include-tier3-dryrun --out "$checks/desktop-health.json" --quiet`.
The UI checks drive the actual workbench in Chrome. Tier 3 checks the golden
scorer with known data. It never invokes a model.

## Desktop reference and touch comparison

The [baseline](fixtures/baseline.json) pins the v2.1 skill revision, rubric,
transcript, synthetic speech and generator. `python -B -m fixtures.weekend
"$checks/weekend" --case small` materializes the same files with job aliases
and relative time labels. Use a fresh directory for `scale` or `missing`.
The sample represents one day of the selected weekend. A separate native
test covers both daylight-saving transitions, including a repeated hour.

To inspect the desktop visually, use the v2.1 sample command with a new
output directory. Its output includes a private loopback link. Keep that
output out of reports.

```sh
python3 -B ../is-photo-curator-v2.1/skill/is-photo-curator/scripts/workspace.py \
  sample --mode preview --out "$checks/desktop" --no-open --json
```

Open that link in a separate local browser session. For example, set
`PREVIEW_URL` privately, then run `agent-browser --session weekend-review
open "$PREVIEW_URL"` and `agent-browser --session weekend-review snapshot -i`.
Use the controls below, then close the named session and stop only that
sample workbench after verifying its process and workspace. The automated
reference uses the same CLI preview builder without leaving a server.

| v2.1 sample observation | iPhone equivalent and deliberate differences |
| --- | --- |
| The verification summary showed no pending items. Fourteen source files produced eleven eligible items and three events. | Review progress counts verified items including non-picks. A paired still and motion count once. The phone sends no sidecar, screenshot or absolute capture date. Unavailable items produce gaps. |
| Similar photos showed one burst. Keeping the blurred second take changed the curated count from seven to eight and the kept count from nine to ten. The correction survived reload. | Compare a001 with the blurred a002 and closed-eye a003. Replace a001 with a002. This swaps and locks two decisions, preserving the number of picks. Kill and relaunch to check the lock. |
| Events and the video lens exposed the brief wave, quiet sunset and birthday sequence. Playback reached the greeting at 4.3 seconds. | Filter by event and scene, inspect all reviewed items or just picks and play the local clip. The replay returns a 2.40–6.60 s birthday range. The desktop visual highlight is 2.45–6.55 s. Both cover 4.20–6.20 s. |
| The desktop sound view distinguished one dialogue example and two environmental examples. | Local playback preserves sound. Optional server evidence is at most six seconds of PCM per request. The model gets numeric levels only. No automatic transcription or listening claim. |
| Library and event views retained the changed choice. | The phone keeps the local asset map, supports a separate decision report and uses the native share sheet. The receiving app determines how Live Photo components are handled. |

Compare the six photo and Live Photo picks a001, a004, a005, a007, a008 and
a009 and coverage of a006, a010 and a011. Preserve the desk pause and quiet
sunset. The scale case adds repeated takes and has nine photo slots. The
gate compares the first eleven by alias and checks total verified coverage.
A script can reproduce these relations exactly. Judge live results by evidence
and explanation, including any differences. Never require identical wording.

## Evidence regression and workbench checks

Run `python -B -m unittest discover -s tests -p test_moonrise.py -v`.
The public replay reconstructs the earlier response shape and cited IDs
without retaining provider prose. The first run accepted the same pick on
both focus orders, missed the new overview contract and sent the old model
and effort. The new controls require a gap for a bare verdict and allow a
framing decision directly. The fine comparison rejects a mislabeled overview,
a single request, a changed crop or target, upscaled or substituted views,
missing citations and duplicate selections. It exercises decline, expiry,
budget exhaustion, locks, direct refusal and unavailable model access.

Independent review found four false positives. A single enlarged preview,
two nearest-neighbor enlargements and a reused detail with shifted subject
boxes all passed after JPEG encoding. Re-encoding the reused detail also
passed. The regression now checks the complete views before the subject
boxes. The loopback HTTPS test checks the refusal before another SDK turn
and verifies that export still references the previous decisions.

Run `python -B -m unittest discover -s tests -p test_details.py -v` for
the second review. Fractional crops and swapped details initially passed,
while re-thumbnailing a real subject erased the lines. The new checks
reject both interpolated crops and swaps, preserve genuine offset details
and leave an explicit gap for perfectly aligned crops whose preview fields
cannot distinguish the two sources. They also exercise a later batch
failure after a successful reassessment and prevent historical or mixed
attempts from inheriting the current model label.

An additional control caught upscaled previews cropped with the phone's
enclosing rectangle, inward rounding and truncation. The test uses both
focus orders and one or two enlarged images. The backend recovery suite
also checks the original strict v1 keys on an upload acknowledgment and
the opt-in model and effort extension after restart.

Run `python -B -m fixtures.focus` to check the model, effort and evidence
at the final provider boundary. The synthetic control reaches the real
App Server twice per order. Its scripted provider must observe the opposite
winner on the reversed pair. Native XCTest runs its own pinned HTTPS
comparison across decline, relaunch and approval in both orders. It uses the
iOS encoder and these same offline responses. Neither establishes live agent
behavior. See the [reviewer guide](backend/REVIEWER.md#what-a-citation-establishes).

On each disposable simulator the control services use loopback and synthetic
samples. Check fresh and saved connections to an old host with only v1 limits.
The matching HTTPS suite sends legacy commands to a current Mac.
A separate control holds the last reservation while the phone withdraws
audio and cancels a second review. Exercise loss of a create before delivery,
loss of its reply, duplicate acknowledgements and a late audio-enabled reply.
On both phones reopen the unconfirmed selection, keep audio off, relaunch
and finish without audio. Verify the next selection cannot start with
53 cents left against a 54-cent hold. Race a second job against the final
balance check and verify that a refused create has no local or host record. Reopening a live selection or changing
its limits must stop new work until the user approves the current terms.
Read-only refresh, local sharing and withdrawal stay available. Check both
the ordinary permission sheet and the largest accessibility text captures
for the playable audio recipient, measured levels, default-off switches
and reachable Cancel. A generated image imported into the simulator's
Photos library exercises offline detail approval, including decline, stale
requests, resume and the explicit transfer. No personal library is involved.

The phone follows the workbench’s Events, Similar, Time, Photos, Videos,
alternatives, selection and export flows. Desktop preview opens already
verified. For a view of work in progress, generate a fresh folder using
the adjacent `hero_sample.build_hero_fixture` and run its `workspace.py
--root <folder> curate --menu 1 --begin-first --visual-only --no-open`.
Open the private workbench in the isolated session during preparation.
Stop at the first review batch and close the session and local service.
There is no need to submit decisions or contact a model. Compare the
stage indicators with the phone’s queue, confirmed uploads and verified
decisions. Check media, event and scene identity, lock and reload, feedback,
audio permissions and export on both devices. The phone uses English labels,
two columns and a bottom action bar, relative times, aliases and local
playback. Phone feedback applies to unlocked choices. The desktop feedback
inbox, transcript, destructive cleanup and automatic film tools are outside
the example. Never count the desktop’s ignored sidecars as phone failures.

## Historical development observations with GPT-5.4 mini at low effort

These sample measurements are from local development runs, before merge.
They vary by host, codec and execution time. See the linked issue for the
merged revision and its separate simulator numbers. All rows cost USD 0.
Bytes are accepted media payloads without HTTP, Base64 and TLS overhead.
SDK attachment counts include resends.

| Path | Reviewed | Client → server bytes | SDK JPEG bytes | Elapsed | Input / output tokens |
| --- | ---: | ---: | ---: | ---: | ---: |
| Desktop replay | 11 | 0 | 0 | 8,497 ms | 0 / 0 |
| HTTPS fixture | 11 | 288,694 | 0 | 547 ms | 0 / 0 |
| HTTPS with explicit sound | 11 | 352,694 | 0 | 555 ms | 0 / 0 |
| HTTPS scale | 110 | 1,214,187 | 0 | 1,258 ms | 0 / 0 |
| SDK burst with scripted detail | 3 | Direct input | 51,579 | 1,559 ms | 200 / 40 simulated |
| HTTPS and SDK with scripted responses | 11 | 208,418 | 384,246 | 3,494 ms | 400 / 80 simulated |

The burst and mixed token examples would cost USD 0.000276 and 0.000552
at the former [GPT-5.4 mini rates](https://developers.openai.com/api/docs/models/gpt-5.4-mini/).
The scripted provider is local. These figures give no evidence of real
provider judgment, billed usage or API compatibility. The optional
[paid check](backend/REVIEWER.md#explicit-paid-synthetic-check) permits
up to two requests on the synthetic burst only. Use it solely with explicit
billing authorization and a dedicated test credential. Inspect the reported
detail count. No live call or physical device is included in the gate.

## Failures that shaped the checks

- Missing generator and v1 files failed the initial contract run. A false
  completion, missing citation, duplicated assignment or invalid range
  still fails after implementation.
- The [service checks](backend/README.md#verification-record) began with a
  missing module. They exposed early HTTP resets, stale evidence references
  and incomplete accounting for rejected verdicts.
- The [reviewer](backend/REVIEWER.md#historical-local-verification-with-gpt-54-mini-and-low-effort) initially
  failed to import. The first burst integration got HTTP 422 for JPEG comments
  preserved by Pillow. A fresh encoding now removes metadata and the
  fixture tests inspect the result. Unauthorized audio requested after
  visible instructions inside an image fails the job.
- Compaction first left work pending. The test now waits for the actual
  App Server compaction item and completed turn, then checks the saved eight
  decisions and remaining clip request across process boundaries. Only
  synthetic provider responses reach that test thread.
- An unregistered example failed the Labs scope check. The new route runs
  the full command. Missing or mismatched native receipts, empty test suites
  and skipped desktop promises fail the gate.
- A clean checkout made with `umask 077` produced a container whose
  unprivileged server could not read `backend/smoke.py`. The image now sets
  read access on the allowlisted server code only. A rebuild from the
  same private sources passed the isolated smoke as UID 10001.
- The 480-pixel portrait initially had an identical preview and detail
  on iPhone. The app now requests a 320-pixel preview, keeping up to
  1,280 pixels for authorized detail. The [comparison capture](walkthrough/02-compare.png)
  shows both sizes. The [restored review](walkthrough/03-restored.png)
  shows the replacement after relaunch.
- Independent review found that withdrawing consent during SDK startup
  could still allow the pending upload. The regression pauses before
  dispatch and verifies zero new provider submissions after cancellation,
  deletion, revocation, expiry or audio withdrawal. Other regressions
  cover stale retries, exhausted reassessment, frame budgets, usage on
  refusal, sound claims, missing Live Photo motion, unsupported clip times
  and changes to event membership.
- The next independent review exposed seven more cases. Interrupted audio
  withdrawal was lost, a refresh could clear the receipt for an upload
  still in flight, and exhausting a later step could strand earlier picks.
  Recovery tests now drop GET and POST, relaunch with sound staged, deliver
  a late acknowledgement and correct a finished batch after a later failure.
  Transfers stay paused until the opt-out reaches the server.
- Decoding at 0, 1 and 2 ms on a synthetic video initially counted a single
  frame three times. A frame just before the clip could also qualify. Both
  clients now refuse those samples and send actual presentation times.
  A single visual text policy rejects claims about songs or applause even
  with level measurements. The fall transition test accepts 01:59 followed
  by 01:01 on the same local day while keeping capture order.
- An incomplete scale receipt once passed by matching only eleven aliases.
  The gate now checks the entire event partition, pick types and counts,
  video coverage, highlight keys and ranges, including whole takes.
- On Xcode 27.3 the original launcher started the app but could not open
  a standalone Simulator window. The launcher now opens Device Hub when
  installed. Press Return to stop the demo and release the device.
- Rechecking the repairs exposed a clip request starting between frames.
  Reissuing a rounded sample time such as 1033 ms could move the request
  one frame earlier. Resume and expiry now reuse 1050 ms for the original
  target while reporting 1033 ms for the actual frame. For a clip that
  cannot be supplied, the owner can finish a cancelled review with eight
  verified choices, make a correction and export after restart. Tests also
  reject quoted speech and past-tense attributions with and without levels.
