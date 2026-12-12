# Recorder defaults and Library Import

[The feature decision](https://github.com/innosage-llc/innosage-labs/issues/139#issuecomment-7230177960)
applies to Android, iOS and Web. A 17-byte text file named `bad.m4a` passed
the old native admission path and failed on Web. [Library Import](https://github.com/innosage-llc/innosage-labs/issues/146)
is the first example of making a shared decision testable.

- Route through [Labs](../../../AGENTS.md) and [Recorder](../../../examples/ai-recorder/AGENTS.md) to one maintained guide. Keep results in the change record.
- Share action eligibility, cancellation, validation, result and retry behavior. Preserve the original M4A, current MP4/MOV extraction and subtitle timing. Keep the platform picker, sample decoder and storage local.
- Exercise synthetic data in disposable environments. Preserve existing service, consent and release restrictions. A native binary rebuild is required for the new local decoder.
- Review repeated gaps after five feature changes. Extend the table as features change.

## Verification

See the [local workflow](../../../scripts/recorder-gate/README.md) for reproduction. The tests use generated audio and video, simulated failures and local browser responses. Physical phones, audible output, live services, publishing and release qualification are outside this evidence.

- TypeScript and 263 Recorder tests passed, plus 38 device-tool tests, eight release-tool tests and 62 local gate tests.
- The Android 15 emulator, iOS 27.2 Simulator and Chromium 159 passed startup and the eight Library cases on the same build per platform. Each saved and reopened the synthetic M4A with the same digest and local ID. Playback progress advanced on each. iOS Settings persistence also passed.
- The browser Library suite passed at six viewport widths. Both simulated service configurations made zero external requests. The MOV and fragmented MP4 cases passed in shared tests. Native movie pickers were outside the runtime check.
- Isolated negative controls detected an iOS policy override, a bypassed Web handler and an unavailable Web action. Local controller tests refused missing, stale, partial or wrong-byte evidence. No PR merge or live service was exercised.

## Delivery follow-up

The maintainer approved delivery. Use one deterministic order for timestamp ties on all three Library screens. Exercise the existing MOV and fragmented MP4 fixtures through the pickers and verify persisted timing alongside the eight M4A cases. Prepare an in-place Android update at version code 67 and internal iOS build 64. Keep public store submission, new services and unrelated draft packaging changes out of scope. Repeat the local checks on the integrated source.

The six-file Android fixture exposed a DocumentsUI grid with a visible preview but no selectable filename for the last two items. Select list view when available and handle the system's optional one-file confirmation. Keep the original startup limits, the visible filename selection, the ten outcomes and the storage checks. Verify this on a fresh emulator and repeat the full integration workflow. This change only affects the test driver.

## Independent review follow-up

The first source review found five issues. The browser now distinguishes an autoplay restriction from a failed decode, and an in-progress import remains cancellable when the surrounding recording detail locks. The real browser test exercises both a denied play request and cancellation while the 2000 px layout shows the list and recording together. Damaged samples remain rejected. The Android test checks the active network before and after playback, explicitly stops the app before reopening it and unwinds its cleanup on the normal timeout signal. A change confined to the Import driver now selects the full journey. TypeScript, all 264 Recorder tests and the expanded 64 gate tests passed locally.

The previously archived iOS build labeled 63 was delivered by Xcode as 64. Use 65 for the internal TestFlight build. Verify the actual upload number independently of the archive label. Android remains 67, with the same package and signer as 66. Repeat the independent review and clean integration checks on this revision.
