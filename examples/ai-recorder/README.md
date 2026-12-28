# AI Recorder

A native iPhone and Android recorder built with Expo. Audio recordings are AAC in an M4A container. Finished files
are stored in the app's documents directory and available for offline playback
after reopening the app.

On Android 10+ in the GitHub APKs and on [internal TestFlight](docs/platform-parity.md),
choose **Record → Add camera**. The preview starts with the camera off and
the microphone ready. Turn the camera on or off before or during a take.
Starting with the camera off saves black video with sound, not an audio-only file.
For audio only, stay on Record. See the
[Android camera guide](docs/interview-camera/README.md).

For recording a remote meeting in a desktop browser using a headset, see the [web recording guide](docs/web-hosting.md).

For local Android playback diagnostics, see the
[Library speaker probe](docs/android-speaker-probe.md).

## Public mobile builds

The `testflight` iOS and `playstore` Android build profiles use Production Free transcription. Recording, importing, listening and reading saved transcripts work locally. On a fresh installation no API key is needed. Open a recording and choose **Send audio and transcribe** to send it to InnoSage. A saved transcript opens in reading mode, with separate actions to view the original or edit a revision.

**Delete recording** in Library removes the selected recording and its saved local results. **Delete transcription account** in Settings requests removal of guest data on InnoSage servers. The app can check a pending request again after restart. Copies saved to another app stay there. On Android, older private Markdown share copies with an ambiguous owner are swept on launch or export after 24 hours.

Existing Android development and service-selection builds keep their configured services.

## Send to AI

Open a recording in Library and choose **More recording actions → Send to AI**. On native camera builds you can also use **Send to AI** directly in video detail. Review the selection, including any sound in the video. Screen and camera may contain the same mix. Switching off the standalone audio does not mute video. Original subtitles and transcript text are separate choices. When exporting extracted audio without video, subtitles follow the audio clock. Movie subtitles follow the video clock. A saved revision or summary can contain the same information.

Preview **meeting.txt** to see the selected file index and optional timecoded original. **Copy instructions** copies the reading guidance only. Add a frame from a saved video with the time slider. Check the preview before sharing. Choose **Share files** and select a compatible destination. No request goes to an AI service from Recorder. The destination controls processing and retention. Check the attachments there before asking a question.

If a destination rejects mixed files, try **Share text & images** or save the files and attach them in the same conversation. Web downloads multiple files as a ZIP when possible. Extract them before uploading individually. Use a folder with enough free space. Native sharing stages temporary copies, pruned after 24 hours on launch or another handoff. If saving stops midway, some copies may already exist. Local deletion does not remove external copies.

### Transcribe or make a smaller video on Web

Open **Library → Import video** and choose a playable MP4, MOV or WebM. Recorder saves the original in this browser with its embedded sound and opens it in the recording detail view. Videos saved on earlier versions open here too. Clearing site data removes Library items. Keep your own backup.

Choose **Transcript → Transcribe audio** to extract a separate M4A on this device and send only the audio to the configured transcription service. The video stays local. **Download audio** becomes available after extraction. Reopening the item reuses its audio and saved transcript. Select a timestamp to seek the video or open **Summary** to work with the transcript. A silent or unsupported track leaves the video playable.

Extraction supports one AAC track in MP4 or MOV and one Opus track in WebM when the browser can decode the audio. Service limits apply to the extracted audio. Free allows up to 15 minutes and 50 MB. For longer interviews, configure InnoSage Pro in Settings and choose Pro before transcribing (up to 4 hours and 512 MiB).

To save space when sharing, choose **Smaller video**. Keep **Balanced** or select **Higher detail** or **Smaller file**, then click **Create smaller video**. Leave the tab open. Recorder saves and opens a new **Smaller copy** entry ending in `-smaller.mp4`. It has its own playback, transcript, summary, download and sharing actions. Removing either item leaves the other intact. Keep enough browser storage for both videos and any extracted audio. For screen and camera recordings, conversion uses the camera view.

All three settings keep the full duration and display resolution. Recorder holds black between repeated solid black pictures while the sound continues. It prefers locally playable HEVC, with H.264 as the alternative. The settings change only the video encoding. Recorder tries to copy compatible AAC packets and otherwise encodes AAC locally. Re-encoding can lose detail. Savings depend on the source and device. An already compact video may have no smaller copy. Check that the destination accepts your MP4.

### Keep a video in Library on mobile

On camera-enabled Android GitHub APKs and internal iOS TestFlight builds, open **Library** and choose **Add recordings** when it’s empty or **+** when it has recordings. Select a playable MP4 in the system picker to save and open a private original on your device. Allow enough space for the file and any smaller copy. Open the video to play it or choose **Transcribe audio** to prepare supported audio locally. Sending audio requires confirmation.

For imported videos and camera recordings, choose **Smaller video → Create smaller video**. If the result is smaller, it opens as **Smaller copy**. Each item has its own **Transcribe audio** action. Keep Recorder open during conversion. On iOS, Balanced uses quality-based HEVC when supported and falls back to bitrate-based encoding. Low-motion scenes can take much less space than busy scenes. Recorder holds repeated exact black frames and checks that the saved audio timeline covers the original before adding a copy. Android uses Media3 with variable bitrate. Both keep the AAC track and reject outputs that are the same size or larger, or change the resolution. Native camera capture limits still apply. Movie playback, audio extraction and compression depend on the device codecs and the file’s tracks and edits.

If **No copy saved** appears, your original is unchanged. When offered, you can select a lower quality setting for less fine detail and a chance of a smaller file. Review the setting, then tap **Create smaller video** to try it. If you want to keep the original quality or no lower setting is available, dismiss the alert and choose **Back to video → Share video** to share the original.

For Web, use desktop Chrome with local video encoding. Conversion supports one video and up to one audio track. Multiple cuts, some edited timelines and unsupported codecs can prevent conversion. Extra metadata and subtitle tracks are excluded from the smaller copy. Cancelling conversion leaves the original in Library.

With Chrome and FFmpeg installed, run `node scripts/verify-smaller-video.mjs http://127.0.0.1:8081/` against a served export. The check uses generated media and intercepts transcription requests. It covers storage failures, cancellation, playback across a black interval, AAC equality, sharing, audio-only uploads, transcript seeking, persistence and independent deletion.

## Share a saved recording

In the Android or iOS Library, find a saved or imported recording and tap
**Share audio**. Choose a compatible receiving app, or save a local copy when
the system offers a Files destination. Sharing uses the original M4A bytes
and works offline without a transcript or account. The receiving app controls
what it saves. The original remains in Recorder.

## Share a saved transcript with Draft on Android

1. Open the recording’s transcript. In the bundled editor, go Back after editing and wait for the local save to finish. In the text editor, tap **Save revision**.
2. Tap **Share transcript** in the upper-right corner of the saved transcript. In Android’s receiving-app list, choose the installed **Draft** PWA. Recorder shares one UTF-8 Markdown attachment with its recording or import date and the saved revision used.
3. In Draft, confirm the page title and save to the workspace paired with Draft MCP D. If Draft is missing from the list, use **More → Save Markdown file** in Recorder, then choose that file in Draft’s Markdown import.
4. Open Draft and Codex Android in split screen. In Codex, ask Draft MCP D to read the exact saved page title and compare the corrected transcript against a named project decision in your connected repository. Ask it to cite the decision and identify what still needs agreement.

The file handoff runs locally on your device. Saving a page follows the workspace’s existing storage settings. Dismissing the Sharesheet lets you retry from the same recording.

## Share a saved transcript from the Web

Open a saved transcript in Library and choose **Share transcript** in the
upper-right corner. Choose **Copy Markdown** and paste into your Codex or
ChatGPT chat. Use the desktop or Web link to open a new chat if needed.

To attach a file, choose **Download Markdown** and add the `.md` to your chat.
When the browser supports Markdown files in its system share picker, **Share
file…** is also available. All choices use the same saved revision, or the
original transcript if there is no saved edit.

## Finalized save recovery (Android)

New Android captures use a stable identity in persistent storage. On cold launch,
a finalized M4A interrupted after Stop is registered once in Library; incomplete
pending output stays unlisted. Existing saved URIs and associated results are
preserved. Active-capture recovery and historical cache migration are outside
this change. See the [reproduction and physical-phone verification guide](docs/finalized-recovery/README.md).

## Product promise and release status

**Promise:** AI Recorder is intended to make Android conversation capture and
local review straightforward: record from the app, continue while the screen is
locked or another app is open, then find and play the M4A locally, including
without a network connection. Transcription and summaries are separate,
user-started actions: the selected service receives the audio or transcript
needed for that request. This is hybrid capture and AI processing, not fully
offline AI. There is no cross-device sync or backup promise. Uninstall removes
app-private files and saved results; it does not delete an original transcript
already retained by the staging Gateway.

### Available in the current Android `main`

- **Capture and review:** Record, Library, and Settings destinations; a large,
  centered recording control; local M4A recording, playback, and relaunch access.
  [Library Import](#import-a-recording) makes a local copy.
- **Transcription choices** depend on the build. [Public builds](#public-mobile-builds)
  use Production Free. Configured development builds can also offer Staging Free,
  separate InnoSage Staging and Production Pro profiles, and a personal OpenAI
  Android pilot. Production Pro requires a production key.
- **Transcript work:** Optional speaker labels (off by default), a preserved
  original, and separately saved local revisions. A completed transcript can be
  reopened offline. The staging Gateway commits original transcripts server-side.
- **Summaries:** Meeting Essentials or a saved Custom recipe from the chosen
  original or revision, using a configured OpenAI Platform key. The user selects
  an available compatible model and thinking level. Custom recipes can require
  web search; returned inline source links are saved with the summary.

Limits are service-specific. The app displays a staging Free limit of up to
15 minutes and 50 MB ([source](https://github.com/innosage-llc/innosage-labs/blob/40d95184a1e7c903b3994818767e59357bbf7392/examples/ai-recorder/Transcript.tsx#L361));
the Gateway rejects source files over 50,000,000 bytes
([limit](https://github.com/innosage-llc/innosage-labs/blob/40d95184a1e7c903b3994818767e59357bbf7392/examples/ai-recorder/server/gateway.py#L20),
[check](https://github.com/innosage-llc/innosage-labs/blob/40d95184a1e7c903b3994818767e59357bbf7392/examples/ai-recorder/server/gateway.py#L203));
the Router owns decoded-duration and admission limits. InnoSage Pro allows up
to four hours and 512 MiB; the direct OpenAI transcription pilot accepts a new
M4A smaller than 25,000,000 bytes. OpenAI requests use the user's project quota.
A provider's availability, quota, and service limits still apply. See the
sections below for key handling, recovery, data flow, and details.

### Evidence and maturity

**Status snapshot:** 2026-11-14, repository `main` at
[`40d9518`](https://github.com/innosage-llc/innosage-labs/commit/40d95184a1e7c903b3994818767e59357bbf7392).
This describes source and verification status, not a production distribution
commitment.

| State | What this document means |
| --- | --- |
| Implemented in `main` | The Android capture, Library, Settings, import, transcription, transcript editing, and summary flows described below exist in source. This is not a claim that every provider operation or failure mode has passed live acceptance. |
| Runtime observed | Android API 36 emulator evidence covers background/screen-asleep capture, saved local playback after relaunch, and Library/navigation states. PR #61's bounded six-run main-versus-candidate control check was 5 PASS / 1 PARTIAL; its original Start error was NOT_REPRODUCED / NOT_FIXED. A later, separate PR #62 run observed a new native Start failure with unknown cause and stage. |
| In development | [PR #62](https://github.com/innosage-llc/innosage-labs/pull/62) is a draft UI refinement: one native action for the circle and label, shared disabled behavior, removal of the competing idle “Ready to record” line, and clearer saved copy. It is not in `main` and is not a released feature. |
| Not established | PR #61's original Start error remains NOT_REPRODUCED / NOT_FIXED; this describes only that bounded check. PR #62 later observed a separate Start failure (“Could not start recording…”) with no successful output and unknown cause/stage. A separately authorized one-Start production Saved proof passed at 320 dp / 200% text for top/bottom reachability, native bounds, and Library handoff; lower Start activation was NOT_TESTED ([immutable report at `14fa865`](https://github.com/innosage-llc/innosage-labs/blob/14fa865f95d2d7ed61bc603d2e63c9c9069e7df2/examples/ai-recorder/docs/single-action/production-small-30m/README.md)). The fresh Start failure and config-transition interrupted capture remain unresolved. Physical-phone spoken-marker continuity, audible TalkBack, controlled native save failures, and live provider acceptance remain separate checks. |
| Platform boundary | Android is the verified platform. [iOS PR #52](https://github.com/innosage-llc/innosage-labs/pull/52) is a draft development candidate; the original candidate was signed, installed and launched on a USB test iPhone; the reconciled source and the complete physical-device journey remain distinct checks. TestFlight delivery was not established by that milestone. Current browser capture is documented in the web recording guide above. |

The merged [PR #61](https://github.com/innosage-llc/innosage-labs/pull/61)
centers the Android recording control. Its merge records source integration, not
a reliability fix or full release acceptance. See the [bounded control evidence](docs/centered-control/ab-native-start/README.md)
and [Android runtime audit](docs/android-runtime-audit/README.md) for the exact
scope and gaps. Engineering inspection tools and design-review artifacts are
QA aids; they are not AI Recorder features or supported app platforms.

### Acceptance and release gates

For an Android staging release candidate, follow the
[offline Library playback verification](docs/release-verification/README.md)
and retain the receipt for the exact installed APK. This check needs a human
listener on the authorized test phone.

- **Capture:** On a physical Android phone, verify spoken markers before screen
  lock, while locked, and in another app remain in the saved M4A in order; verify
  local playback after relaunch and offline. Emulator evidence alone does not
  close physical-phone acceptance.
- **Provider and data flow:** For each offered service, verify the selected route,
  key/quota requirements, exact size and duration limits, original/revision
  distinction, and same-operation recovery behavior. Clearly disclose that
  remote requests leave the device and that staging Gateway retains original
  transcripts server-side; do not describe AI processing as offline or all data
  as local.
- **UI follow-up:** The bounded PR #62 production Saved proof passed top/bottom
  reachability, native bounds, and Library handoff at 320 dp / 200% text; lower
  Start activation was NOT_TESTED. PR #62 remains draft/blocked pending a fresh
  user risk decision because the separate new Start failure and config-transition
  interrupted capture remain unresolved. Do not infer reliability from PR #61's
  5 PASS / 1 PARTIAL check.
- **Platform claims:** Claim iOS availability only after the signed installation
  and physical-device capture, playback, import, relaunch, and supported-provider
  journey are verified. Do not claim web support from Expo compatibility alone.

Use Node 24, a JDK and an Android SDK compatible with Expo SDK 58. Connect an
Android phone with USB debugging or start an emulator, then run:

```sh
npm ci
npm run android
```

This sample needs a native build because Expo Audio configures a microphone
foreground service. [Expo Audio background recording](https://docs.expo.dev/versions/latest/sdk/audio/#recording-audio-in-the-background)
describes the service and notification. The app asks for microphone permission and
offers notification permission so Android can show the ongoing recording.

1. Start recording in the app and say “before lock.”
2. Lock the screen, wait briefly and say “while locked.”
3. Unlock, switch to another app and say “in background.”
4. Return to Recorder, stop, and play the saved M4A. Check that all three phrases
   appear in order. Reopen the app and play it again with airplane mode on.

Start each recording from the visible app. Stop the recording before force-stopping
or uninstalling the app. Android app storage is removed on uninstall. This example
covers Android capture and playback. Those features work offline without a server.

Engineering verification used an Android API 36 emulator with no default
network. The recording service remained active while the emulator was asleep
and while Settings was foregrounded. Stopping added a playable 19-second AAC
M4A to the list immediately. Playback started after a cold relaunch. Physical
phone acceptance and spoken-marker continuity remain separate checks.

## Transcription milestone

Open a saved M4A in Library, choose **Transcript**, check the displayed service,
and tap **Transcribe** to authorize upload. Opening Transcript keeps a new recording
local. The first Free submission provisions a device guest credential for the
selected environment and saves it in Expo SecureStore. Recovery uses the original
service, operation and guest identity. Staging Free remains available in the
Staging build. A private Android parity candidate can pair both environments
after the Production service is qualified.

For an installable Staging Android release, set the approved input before Expo
prebuild and keep both values set through the existing offline Gradle release recipe.

```sh
export RECORDER_STAGING_ANDROID_RELEASE=1
export EXPO_NO_DOTENV=1
export EXPO_PUBLIC_RECORDER_GATEWAY_URL="$(node -p "require('./recorder-free-targets.json').staging")"
```

The app config rejects a missing or different build input for that release.
The separate `RECORDER_PARITY_ANDROID_RELEASE=1` marker requires both exact
allowlisted inputs before prebuild. Use the same Staging input and set
`EXPO_PUBLIC_RECORDER_PRODUCTION_GATEWAY_URL` to `production` from
`recorder-free-targets.json`. The Staging-only marker excludes the Production
input. Android Production Free requires a Guest response that
identifies the Production environment. Verify both live environments before
publishing a parity build.
For Android local voice profiles, set `EXPO_PUBLIC_RECORDER_LOCAL_VOICE_PROFILES=1`
and point `RECORDER_LOCAL_VOICE_ASSETS` at the pinned CAM++ inputs. Choose one
release marker and keep it set through prebuild and Gradle. The Staging build
opens the existing Staging vault. The parity build uses Production Pro for voice
profiles and a separate Android Keystore alias and file per Production account.
Existing recordings retain their original service. The default local Android
recipe produces a test-signed verification APK. Use the designated release
signer before distributing an Android production build.

Without an approved input, a development build marks Free transcription
unavailable. Older jobs recover with their original credential when it belongs
to the approved Staging route. Recovery for a different historical origin
requires evidence that both routes share the same identity authority and data.
Keep older Staging credentials in place during upgrades.
Before reverting to an older build, finish jobs created with the new Free
credential storage. Older builds cannot resume jobs that exist only in the new
format. Preserve local recordings and completed transcripts throughout.

The single-worker FastAPI Gateway uses SQLite and the Speech Router's
Recorder-specific Free Guest profile. Configure these server-only variables:

- `RECORDER_ENVIRONMENT`, `staging` by default or explicit `production`.
- `RECORDER_DB`, a private SQLite database path owned by that instance.
- `RECORDER_ROUTER_URL`, the Router HTTPS origin or loopback forward.
- `RECORDER_ROUTER_TOKEN`, the Router service credential.
- Optional `RECORDER_PILOT_TOKEN` for legacy Staging recovery. Production must leave it unset.

Install `server/requirements.txt` in a virtual environment, then run
`uvicorn gateway:app --app-dir server --host 127.0.0.1 --port 8785 --workers 1 --no-access-log`
behind HTTPS. For this bounded staging milestone, the existing staging Router
can forward its explicitly enabled `/recorder` paths to the private Gateway.
Guest registration is capped at 1,000 identities per deployment. A Production
instance requires a separate private process and state, the fixed Production
Router HTTPS origin, and its existing environment-specific service authority.
Production startup rejects an existing unmarked or Staging-marked database.
The private environment probe lets the Router check the expected Gateway
before forwarding audio or credentials on the same TLS connection. Its Guest
response names its environment and its account digest is distinct
from Staging. Preserve the existing Staging database and pilot recovery on
upgrade. The inactive candidate grants no service rollout.

Each guest can retrieve only its own operations. The Gateway buffers an upload
up to the existing Free limit before forwarding it. The Router owns decoded
duration, size and admission limits. A saved operation ID recovers the same
Router job after ambiguous network failure. An expired or terminal failed job
requires an explicit new transcription. Global ASR concurrency remains one.

The Gateway commits the original transcript before reporting completion and
cleaning up the upstream artifact. Original and edited transcripts are also
retained separately on the phone. Reopening a saved transcript works offline.
The staging Gateway commits original transcripts server-side. It does not
provide server-side editing or cross-device synchronization in this milestone.

### Identify speakers

Before a new transcription, optionally turn on **Identify speakers**. The default
is off. The selection belongs to the saved operation and stays fixed during
retry/recovery. Existing recordings and plain-mode operations remain readable.
The configured Router must already support speaker attribution; unavailable
admission offers an explicit new transcription with the switch off.

On an internal Android build using **Staging Pro**, a saved refusal of the
first speaker reservation stays declined after reopening. Wait for
service availability before choosing **Start new transcription**. Confirm
only if you intend to send the recording.

For an older entry with **Status unknown**, keep the app and recording in
place. **Check status** and **Retry recovery** only read the saved session.
Version 67 did not record which Pro key started a request. Even a valid key
for the same account cannot prove continuity. An existing control receipt
can still recover progress or a result. A reserved session without proof
remains status-only. Without a verifiable receipt, preserve the entry for
support. Avoid creating a copy or starting over.

New Android speaker requests on version 68 save a key fingerprint before
reservation. Keep the original Staging Pro key configured. If a reservation
or renewal reply is lost, check status. When the app can verify that no
upload was attempted, **Resume setup** can reconnect or reserve that same
request within its time limit. Confirming setup sends no audio. Closing the
screen cancels pending setup. If the reservation request already started,
check its status on reopen. If the app shows **Ready to upload**, confirm
**Resume upload** separately to send the recording. The
client verifies the key, account, operation and receipt again after hashing.
Before the first transfer it requests current permission for that same session,
checks that the encrypted request and latest status permission have been saved
to disk, and records that the upload may have started. If the reply is lost, keep the
entry and check status. A reserved job alone cannot authorize a second upload.
If the app cannot verify its local record or the original permission after a
possible transfer, keep the recording and app data for support.
If access expires during renewal, check the original operation. A saved first
authorization refusal can still offer **Use Free** when Pro settings are unreadable
or the key has been removed. Free requires an eligible environment and audio up
to 15 minutes and 50 MB. Selecting Free sends nothing. A separate transcription
requires confirmation. If service cleanup remains pending after a no-speech
result, reopen the entry to retry cleanup with its original permission.

Attributed editable text uses Speaker 1 / Speaker 2 and Unknown speaker labels.
These labels distinguish voices within the recording. The plain original,
speaker attribution and saved revision are retained independently on the phone.
An attribution failure leaves the plain transcript available with a visible
message. Speaker processing may take longer than plain transcription.

Saved word-level speaker timelines are presented as readable same-speaker
paragraphs using the original transcript's punctuation and spacing. Reopening
an existing result applies the presentation fix without another transcription.
Custom saved revisions remain editable as saved. If source words do not align,
the existing attributed text is retained rather than guessing missing words.

The engineering Android candidate supports encrypted local profiles and manual speaker assignment. The on-device matching trial and its build conditions are documented in the [VoiceProfile v1 contract](docs/voice-profile/v1.md).

## InnoSage Pro access

Open **Transcription service** and choose **InnoSage · Staging** or
**InnoSage · Production**. The default remains Staging on upgrade. Changes apply
only to new transcriptions; saved and in-flight jobs keep their original service.
The transcript screen shows that actual service, even if the default has changed.

Enter the matching environment's Pro key and choose **Verify and save key**.
The masked field clears after saving and when switching services. Each service
has a separate encrypted SecureStore profile; removing one key leaves the other
untouched. Validation and new paid admissions use the canonical paid API.
Keys are never migrated, silently retried against another service, or sent to
Router/Edge. A staging key is not a production key.

Production uses the existing paid Draft Worker at `https://api.draft.innosage.co`
and Router at `https://speech-router.innosage.co:8443`. Staging uses
`https://api-staging.draft.innosage.co` and `https://rd.innosage.co:8443`.
These origins are fixed in `ServiceConfig.ts`; the old Pro build environment
variables no longer control runtime routing. No backend deployment is required.
Production Pro requires a production Pro key and never falls back to staging.
Free availability follows the [build configuration](app.config.js).
Existing Free jobs retain their legacy Gateway connection and recovery identity.

For the personal Android OpenAI pilot, choose **OpenAI** in **Transcription
service**, then verify and save your OpenAI Platform project key. The project
needs access to GPT-Transcribe and sufficient API quota. The key is stored
in device SecureStore. Recorder sends a new M4A under 25 MB directly to OpenAI
over HTTPS. The first transcription verifies actual access and uses your
project quota. The result and any revisions are stored locally. Reopen the
recording to read or manually play the original audio.

Paid transcription follows the existing four-hour decoded-duration policy.
This sample enforces the effective 512 MiB source limit. Router's larger source
advertisement is tracked separately in Infra #205. Audio hashing reads 1 MiB at a
time; the Android Expo module uploads the app-private file in 64 KiB chunks using
fixed-length HTTPS, redirect refusal and cancellation. Originals and attributed
text are saved before remote cleanup. Retained capabilities allow same-operation
cleanup recovery. This Android milestone's real Pro and long-audio acceptance is
recorded separately from deterministic protocol tests.

Run `npm run test:transcript` and `npm run typecheck` for local protocol checks.

### Import a recording

On Android and iOS, use **Add recordings** or **+** in **Library** and choose an
audio-only M4A. On Web, choose **Library → Import audio**. Web’s audio importer
and native builds that import audio only can also extract sound and subtitle
timing from an MP4 or MOV with supported AAC audio. Recorder preserves the
original M4A bytes and displays the source filename in Library. On Web, reopen
in the same browser profile and origin.

Import stays local, with no app-imposed file size limit. Allow space for
temporary files and the saved audio. Large media indexes still need memory.
Sending audio for transcription requires a separate action. The selected
service’s limits apply then, and the audio stays playable even if the service
cannot accept it. If a save fails, check storage and choose the file again.

### Meeting Essentials

Save an OpenAI Platform key in **Transcription service** settings. Open any
completed transcript and tap **Summarize**. Select **Meeting Essentials** and a
compatible model from the OpenAI project's model list. Choose the original or
a saved revision, then tap **Generate summary** to send that text to OpenAI.
The latest summary is saved locally alongside its model and source. Reopen
the transcript and tap **Summarize** to read the saved result.

Summary model selection is limited to GPT-5.6 and newer compatible GPT models
visible to the configured OpenAI project. Choose Light, Medium, High, or Extra
high thinking. Use **Custom recipe** to enter and save reusable instructions.
Enable **Search the web** for a custom recipe to require an OpenAI web search
during generation. Source links appear inline and persist with the summary.

## Android app shell

The bounded Android shell uses the installed Expo UI Material 3 `NavigationBar`,
`NavigationBarItem`, `TopAppBar`, and `IconButton`, plus official
`@expo/material-symbols` assets. The three roots are **Record**, **Library**, and
**Settings**. Import is a Library action, not a destination. Transcription service
is a Settings detail; a recording's Transcript is a Library detail. These detail
screens retain the existing modal lifecycle and now have a fixed native top bar.
This is not an Expo Router migration or an iOS navigation implementation.

The recorder/player controller stays mounted above root content changes. During
recording, other roots show a return-to-recording action. Starting, saving, and
importing temporarily lock root controls. Android system Back from a secondary
root returns to Record; from a detail it uses the same guard as the top Back
button. Transcript Back waits for submission/save/summary operations and unsaved
OpenAI results, and confirms before discarding an edited revision. A background
remote job retains its existing recovery identity. No navigation action submits
new audio or verifies a key.

Safe area ownership is explicit: React Native owns top/side insets; the native
bottom bar owns bottom system insets. Detail content scrolls below its fixed
header. Status-bar icons follow the existing application theme. Library remains
virtualized. This compact Android baseline does not invent a phone drawer,
expanded rail, or new product destinations. Future larger-screen or iOS support
needs its platform-native adapter and runtime verification.

Run `npm run test:navigation` alongside typecheck and the transcript tests.
For future apps, first inventory their installed native controls and navigator,
write a destination/action and state-ownership contract, and reuse those controls.
Do not copy this bounded modal controller into a deeper route hierarchy: evaluate
the SDK-compatible Expo Router native stack/tabs and preserve long-lived audio
state above route mounts. See [Expo UI SDK 58](https://docs.expo.dev/versions/v58.0.0/sdk/ui/)
and [Expo native tabs](https://docs.expo.dev/router/advanced/native-tabs/).

### Local iPhone development
See [Physical iPhone development](IOS_DEVELOPMENT.md) for the local build path,
signed-device requirements and verification limits. [TestFlight preparation](TESTFLIGHT.md)
is separate; a local build does not publish or submit an app.
