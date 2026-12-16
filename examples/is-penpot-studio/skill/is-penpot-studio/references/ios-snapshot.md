# iOS app snapshots

Create a reference page from the running app or refresh a page previously
created by Studio. Each named board holds a full-resolution screenshot.
The page shows the tested revision, Simulator and capture date.

## Keep the latest-main page current

Use one `iOS · Latest main` page per app file as the runtime reference. Read
the [file index](canvas.md#use-the-file-index) after matching the file. Give
the first capture the standard page name and pin its page ID for every
refresh. Reuse the existing boards by state ID. Design proposals go to the
matching feature page in the same file.

The latest-main page accepts captures from the current `origin/main` commit.
Confirm that remote points to the app's source repository. Use a clean
checkout at the full commit, build and run it, and record the commit of that
build. Store the capture files and spec outside the checkout. Set
`source.checkout` in the spec to that checkout. The generator checks both
checkout HEAD and `origin/main`. The agent verifies that the captured app
was built from the stated commit. Git verification alone cannot verify what
the screenshots depict.

After the first successful publish, add the stable **iOS runtime snapshot**
link to the existing file index. Reuse an entry if it already points to the
same page. A new app file may start with an index and its first feature page
before it has a runnable build. Keep the source revision and capture date
with the snapshots. For an existing file, add or repair the index entry when
the person includes it in scope.

## Capture the requested states

1. Match the Penpot destination through [Connected tabs](connections.md).
   Confirm the file ID and either the new page name or the existing snapshot
   page ID. For a refresh, read the page's `penpot-studio` shared plugin data
   at `ios-snapshot` to recover the app ID and saved state IDs.
2. Resolve the requested source revision before building. For latest
   `main`, fetch and record its exact commit. Use the app's normal build
   command in its project, or install its supplied Simulator `.app`.
   Verify the installed build and record the artifact or build identifier
   when a commit is unavailable.
   Keep each snapshot tied to one build. SwiftUI, UIKit, Expo and other
   frameworks can use the same publishing workflow.
3. On a Mac with Xcode, target a dedicated booted iOS Simulator by UDID.
   Reuse the project's UI tests or available Simulator controls to reach
   each requested state. Seed synthetic app data only when a state needs
   it. Wait for an observable UI landmark and inspect each PNG before
   approving it for transfer. Use the actual device, runtime and scale.
   Check supplied captures the same way and use their original provenance.
4. Use stable IDs such as `library.empty` across runs. A refresh recaptures
   the previous states and can add more. Report any state that is blocked
   by hardware or account access. When a required state is missing, keep
   the captured files available and leave the published revision in place.

### Reuse an earlier screenshot-only page

For an existing `iOS · Latest main` page without Studio metadata, adopt it
during its first verified latest-main refresh. Resolve the exact file and
page IDs and confirm that the page holds runtime screenshots. Map every
existing board to a captured state in `target.adopt.boards` using
`{ "stateId": "library.empty", "boardId": "<existing board UUID>" }`. Include
`target.adopt.captionId` for the existing source label when present. Studio
reuses those boards and image layers in place. After verification, omit
`adopt` from later refresh specs and keep the page ID and state IDs.

For example, capture a verified state with this command.

```sh
xcrun simctl io "$STUDIO_SIMULATOR_UDID" screenshot library-empty.png
```

## Prepare the Penpot requests

Keep the PNGs with the spec. Set `target.pageId` to the confirmed page ID
for a refresh. For a new page, omit that key and choose an unused name.
`scale` is pixels per point. It defaults to 1 when the capture's density is
unknown. This example uses the iPhone 17 Pro's 3× capture.

```json
{
  "version": 1,
  "target": {
    "fileId": "<verified Penpot file UUID>",
    "pageName": "AI Recorder · iOS snapshot"
  },
  "app": {
    "id": "co.innosage.labs.airecorder",
    "name": "AI Recorder",
    "revision": "<tested commit or artifact ID>",
    "device": "iPhone 17 Pro",
    "runtime": "iOS 27.2"
  },
  "capturedAt": "2026-12-15",
  "scale": 3,
  "states": [
    { "id": "library.empty", "label": "Library · Empty", "png": "library-empty.png" }
  ]
}
```

Use the bundled [request generator](../scripts/ios-snapshot.mjs) with Node
and pass a new directory for its output.

```sh
node "$STUDIO_SKILL_DIR/scripts/ios-snapshot.mjs" snapshot.json ./penpot-requests
```

For the permanent latest-main page, set `target.pageName` to
`iOS · Latest main`, `app.revision` to the verified full commit and
`source` to `{ "checkout": "<app Git checkout>" }`. This checkout path
stays local. Immediately before publishing or resuming, check the original
spec against its bundle again.

```sh
node "$STUDIO_SKILL_DIR/scripts/ios-snapshot.mjs" --check-source snapshot.json ./penpot-requests/manifest.json
```

## Publish and verify

- Follow the remote Penpot preflight in [the skill](../SKILL.md). Use the
  verified connector and tab for every request. Read `manifest.json` and
  send each listed file in order as `execute_code`'s `code` argument. Pass
  through the host's tool bridge so PNG data stays out of chat. For large
  request files, read bounded chunks locally and reassemble before calling
  the connector. The generator splits large images across upload requests.
- The preflight verifies the file and page. Media stages before the page
  opens for editing. Each board update reuses its state ID. The final
  verification must report the same page, the requested revision, and all
  expected states with their board IDs. Inspect the result on the canvas
  or export representative boards. Return the verified page link,
  revision, states and observed capture gaps.
- After an interrupted write, inspect the same page and resume with the
  original request directory. A pending refresh shows its status on the
  canvas after the first board write. The source label changes to the
  new revision after all boards pass read-back. If preflight reports the
  run already published, send the open and verify requests to recover
  the result. If `origin/main` has advanced, capture the new commit and
  include every published or partially added state. If the page is still
  being adopted, keep the original board mapping. Retain the PNGs and
  manifest if the remote connection or file edit access is unavailable.

## Example with AI Recorder

Capture **Record · Ready** and **Library · Empty** on a fresh Simulator.
Use the bundled [test tone](https://github.com/innosage-llc/innosage-labs/blob/main/examples/ai-recorder/scripts/fixtures/recorder-test-tone.m4a)
in the app's Import audio flow to populate Library. Capture the imported
recording detail. Use IDs such as `record.ready`, `library.empty` and
`audio.detail` again on the next revision. [Recorder build notes](https://github.com/innosage-llc/innosage-labs/tree/main/examples/ai-recorder)

For **Video · No copy saved**, use the internal iOS feature profile and
import the synthetic clip below as video. In its detail, choose
**Smaller video**, leave **Balanced** selected, then choose
**Create smaller video**. Wait for the alert and **Select Smaller file**
before capturing `video.no-copy`. The lower setting and permission
prompts can each have their own state ID. The simulator can exercise
that conversion with local files. Live microphone and camera states
depend on the available device inputs. [Recorder platform guide](https://github.com/innosage-llc/innosage-labs/blob/main/examples/ai-recorder/docs/platform-parity.md)

```sh
ffmpeg -f lavfi -i smptebars=size=960x540:rate=24:duration=16 \
  -f lavfi -i sine=frequency=620:sample_rate=48000:duration=16 \
  -af volume=0.08 -c:v libx264 -preset medium -crf 34 -pix_fmt yuv420p \
  -c:a aac -b:a 32k -use_editlist 0 'Studio clip.mp4'
```
