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
   browser routing rule is a fixture aid, not a security sandbox for app code.
   Use synthetic or explicitly authorized media only. Inventory the states and
   pick each stable ID, fixture and expected visible landmark *before* capturing.
   Include entry and empty screens, in-progress work and handoffs, results,
   and meaningful interruption and recovery states. A landmark should distinguish
   this state from adjacent states: use the visible role/name, status or a specific
   visual cue in the captured viewport, not a hidden test attribute or a blanket
   delay. Check that it is visible before capturing, and wait for fonts and visible
   images. Drive real links, buttons and dialogs; use controlled fixture events when
   a state is otherwise impractical to reproduce. Capture the viewport (no browser chrome, OS dialogs or
   test overlay). Review every PNG for visual correctness and private content,
   including paths and account names. Do not publish if an expected state is
   missing; retain the last complete snapshot. For wider discovery work, account
   for planned but untested states in the coverage matrix instead of silently dropping them.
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
   states and gaps. Evidence of one state does not prove every action on the screen.

## Coverage and motion

For an audit or a journey with loading, transitions or recovery, use structured
coverage. Add `evidence` to every captured state and `coverage` to the spec.

| Classification | Meaning | Spec |
| --- | --- | --- |
| Observed | Actual runtime reached through normal actions in the synthetic fixture | `"evidence": {"kind":"observed"}` |
| Replayed | Actual app rendered an injected or recorded condition, such as an aged progress receipt or interrupted request | `"evidence": {"kind":"replayed","reason":"Progress clock advanced past the stale threshold"}` |
| Uncovered | Planned state not captured or verified; no screenshot board | Add its own stable `id`, `label` and `reason` to `coverage.uncovered` |

Pause incidental animation for ordinary stills. For the animation itself,
list at least two distinct captures in actual playback order in both `states`
and the sequence record: record integer
milliseconds since the trigger and assert the visible landmark at each still.
If sampling a timeline, initialize it with the real trigger and record its
actual time; do not draw new content or guess timing from an unrelated frame.
Verify the intended visual target as well as the motion. Also capture the
same journey under the browser or OS reduced-motion preference, or list that
case as uncovered. An in-app animation toggle is a separate interaction; it
is not proof of reduced-motion support or that the underlying work stopped.

This fragment assumes the named frames and reduced-motion capture already
exist in `states` with their own fixture IDs, landmarks and provenance.
Use `"reducedMotion": {"uncoveredId":"…" }` to reference a declared gap instead.

```json
{
  "coverage": {
    "uncovered": [
      {"id":"upload.server-unavailable", "label":"Server unavailable", "reason":"No disposable server-failure fixture"}
    ],
    "motion": [
      {
        "id":"upload.panel-opening",
        "trigger":"Click Show details",
        "frames":[{"stateId":"upload.panel-first", "ms":0}, {"stateId":"upload.panel-settled", "ms":250}],
        "reducedMotion":{"stateId":"upload.panel-reduced"}
      }
    ]
  }
}
```

Use the browser check to confirm frame pixels really differ; the publisher
validates metadata and distinct PNG bytes, not whether pixels or visual cues
are correct. It labels replay, timed frames and reduced-motion boards, adds
coverage totals to the source caption, and returns evidence and gaps with
the read-back receipt. Summarize the most relevant gaps in the handoff.
Penpot contains still frames, not a playable animation. Legacy still-only
specs continue to work; once a page carries structured coverage, keep it on
subsequent refreshes.

**Worked example:** [Photo Curator fixture and replay](https://github.com/innosage-llc/innosage-labs/tree/main/examples/is-penpot-studio/verification#web-workbench-snapshots-with-photo-curator).
