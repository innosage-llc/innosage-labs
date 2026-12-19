# Snapshot a fixture-driven web app

Choose this route when you need evidence of what a running application actually
showed. Each state becomes a full-resolution screenshot in its own named Penpot
board. This is not a DOM import, an editable reconstruction, or an interactive
prototype. Use the design workflow for editable proposals.

1. **Identify the destination.** Follow [Connected tabs](connections.md).
   For a new project and file, use the requested team and remote dashboard;
   verify the team's name, destination IDs and sharing scope before upload.
   Never reuse another app's file. For an existing app, read the file index,
   pin the snapshot page ID, and recover the previous state IDs from
   `penpot-studio / web-snapshot`.
2. **Pin the actual runtime.** For **Web · Latest main**, use a separate clean
   checkout at the current origin/main commit. Start the real app from that
   checkout, not a stale server, production site, design mock, Storybook story
   or a simulated DOM. Record the app revision, browser/version, viewport,
   device pixel ratio, locale and fixture recipe. Git proves source identity,
   not which app produced the pixels.
3. **Use known data and ordinary UI actions.** Start an isolated browser
   context and a disposable fixture workspace in a trusted app checkout. A
   browser routing rule is a fixture aid, not a security sandbox for app code. Use synthetic or explicitly
   authorized media only. Decide each state's stable ID, fixture and expected
   visible landmark *before* capturing. Seed the backing data through the
   app's supported fixture harness; drive real links, buttons and dialogs.
   Wait for the landmark, fonts and visible images. Disable transient animation
   where appropriate. Capture the viewport (no browser chrome, OS dialogs or
   test overlay). Review every PNG for visual correctness and private content,
   including paths and account names. Do not publish if an expected state is
   missing; retain the last complete snapshot.
4. **Generate and verify.** Save the PNGs and spec together outside the
   checkout. For two different viewports, give the states distinct IDs.
   `scale` is PNG pixels per CSS pixel (1 for Playwright CSS-scale screenshots).
   This spec illustrates one state; include *all* the states actually captured.
   The fixture ID is not a path, customer name or signed URL.

   ```json
   {
     "version": 1, "platform": "web",
     "target": {"fileId": "<confirmed file UUID>", "pageName": "Web · Latest main"},
     "source": {"checkout": "<clean app checkout>"},
     "app": {"id": "is-photo-curator", "name": "Photo Curator",
       "revision": "<full main commit>", "device": "Desktop · 1200×800 CSS px",
       "runtime": "Chrome <tested version> · zh-CN"},
     "capturedAt": "<YYYY-MM-DD>", "scale": 1,
     "states": [{"id": "collection.selected", "label": "Selected highlights",
       "fixture": "photo-curator.two-events", "landmark": "导出精选集 enabled",
       "png": "collection.selected.png"}]
   }
   ```

   ```sh
   node "$STUDIO_SKILL_DIR/scripts/app-snapshot.mjs" snapshot.json ./penpot-requests
   node "$STUDIO_SKILL_DIR/scripts/app-snapshot.mjs" --check-source snapshot.json ./penpot-requests/manifest.json
   ```

5. **Publish and read back.** Follow the [same ordered upload, resume and
   read-back protocol as iOS](ios-snapshot.md#publish-and-verify), through the
   verified remote MCP session. Do not include any base64, browser connection
   URLs or device paths in chat or the repo. At first publication, put the
   verified page link on `00 · Start here` under `web-runtime-page`; proposals
   never edit a snapshot page. On refresh, set `target.pageId` and reuse state
   IDs and boards. If main advances before publishing, rebuild and recapture;
   if any requested state fails, do not claim a complete latest-main refresh.
   Compare exported board pixels (or render and inspect representative boards)
   against the runtime screenshots; return the page link, commit, tested
   states and gaps. Reporting a state means you observed that state, not that
   every action on that screen was tested.

**Worked example:** [Photo Curator fixture and replay](https://github.com/innosage-llc/innosage-labs/tree/main/examples/is-penpot-studio/verification#web-workbench-snapshots-with-photo-curator).
