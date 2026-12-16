# Check an iOS snapshot and refresh with Field Notes

Field Notes is a small SwiftUI fixture with an empty library, a populated
library and a note detail. It uses only synthetic content. The fixture
targets iOS 17 or newer and builds with Xcode's Simulator SDK.

For the file layout and the two example Studio requests, start with the
[Field Notes how-to](../skill/is-penpot-studio/references/field-notes.md), also
available as menu item **9**. This two-build exercise uses a separate fixture
snapshot page with artifact IDs. Use a verified Git commit for
`iOS · Latest main`.

## Build and capture

Run from this directory with an empty temporary output directory.

```sh
STUDIO_FIXTURE_DIR="$(mktemp -d -t studio-field-notes)"
bash build-swiftui-fixture.sh "$STUDIO_FIXTURE_DIR/Initial.app" initial
bash build-swiftui-fixture.sh "$STUDIO_FIXTURE_DIR/Refresh.app" refresh
```

Use a dedicated booted iOS Simulator and set `STUDIO_SIMULATOR_UDID` to
its UDID. Install the initial app and launch one state at a time.

```sh
xcrun simctl install "$STUDIO_SIMULATOR_UDID" "$STUDIO_FIXTURE_DIR/Initial.app"
xcrun simctl launch --terminate-running-process "$STUDIO_SIMULATOR_UDID" \
  co.innosage.studio.fixture.fieldnotes -studioState empty
```

Wait for **No field notes**, then capture **Library · Empty**. Relaunch
with `-studioState library`, wait for **Harbor walk** and the 8:00 entry,
and capture **Library · Populated**. Use state IDs `library.empty` and
`library.populated`. Follow the bundled guide to publish build 1 to a
new page in a scratch Penpot file. Keep the page ID and the two board
IDs from the verify response. [Snapshot guide](../skill/is-penpot-studio/references/ios-snapshot.md)

Use a fresh install of the refresh build on the dedicated fixture
simulator. Verify the installed executable against `Refresh.app/FieldNotes`
when replacing the fixture in an existing Simulator.

## Check the refresh

Capture the same two states. Build 2 shows **No field notes yet** and
changes the Harbor walk time to 8:30. Relaunch with `-studioState detail`,
wait for the full Harbor walk entry, and capture **Note · Detail** as
`note.detail`.

Prepare new requests with build 2's screenshots, the same app ID and the
existing page ID. The final result should contain:

- The original page ID and two original board IDs.
- New image IDs and PNG hashes for the two updated boards.
- One new board for `note.detail`, for three boards total.
- The build 2 revision in the page text and verification response.

Repeat preflight with the same build 2 requests. It should report an
already published run. Open and verify again to recover the same result.
