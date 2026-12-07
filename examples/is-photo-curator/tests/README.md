# Photo Curator maintainer verification

This guide contains the technical verification details previously included in the English user README. The user-facing guides are [English](../README.md) and [简体中文](../README.zh-CN.md).

## Verify with synthetic photos

Run from `examples/is-photo-curator` in a clean reviewed checkout. Set `REV` to the full current commit SHA and `DIR` to an isolated user skills directory.

1. Plan an isolated installation with `bash setup.sh --plan --revision REV --skills-dir DIR`, then apply with the same arguments and the printed `--expect-plan TOKEN` in place of `--plan`.
2. Open a folder containing copies or synthetic photos, select menu option 1, and check that the bundled page opens in the default browser. Review a photo, save a choice, and refresh to verify persistence.
3. Confirm organization on the copies, then restore them and verify the original paths. Select menu option 2 and verify that setup reports reuse for the same revision or update for a newer revision.
4. With an organized test workspace, enable retained-photo archiving and mark an ambiguous clip as independent. Confirm that the original files stay in place until **确认整理**, then check **保留照片** and **独立视频**. For a Diffusion Studio workspace, check both `path` and `source` in `assets.yml` after confirmation and after restoration.

The local automated regression test is [test_incremental_archive.py](test_incremental_archive.py).

## Advanced integration

In a Diffusion Studio workspace, organization incrementally updates both local path fields (`path` and `source`) in the root `assets.yml`. Restore recovers the original paths and manifest contents. See the [skill contract](../skill/is-photo-curator/SKILL.md).

## Historical verification

The previous README records verification on macOS with an isolated skill installation and a synthetic JPEG in Chrome: fresh install, reuse, update, preview, choice persistence, organization, and byte-for-byte restoration passed. This is a historical result, not a new test run for the documentation change.

Windows has since been tested according to founder feedback; no new platform test was run as part of this documentation change. The repository provides a ChatGPT Web account-upload and Desktop Commander route, but this documentation change does not establish a new end-to-end verification result for it.

This Labs example is based on the supplied Photo Curator V2 skill. The bundled workbench and journal format are shared across supported platforms.

See the [agent setup guide](../llms.txt) and [platform reference](../skill/is-photo-curator/references/platforms.md).
