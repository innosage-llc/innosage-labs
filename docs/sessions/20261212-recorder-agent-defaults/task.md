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
