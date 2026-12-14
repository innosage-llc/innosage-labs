# AI Recorder engineering defaults

**A feature request covers Android, iOS and Web by default.** Plan the smallest useful outcome that works across all three. The device in a screenshot tells you where to reproduce the problem. Respect explicit limits. A repair that restores existing behavior on one platform can stay local. If the scope needs to shrink, surface the gap before implementing a one-platform feature.

## Camera recordings in Library

A saved camera take has one local Library entry. Open the entry to play the original offline. On desktop Web switch between the screen and camera at the same position. Mobile captures one camera view. [GitHub Android APKs](./interview-camera/README.md) (Android 10+) and internal iOS TestFlight builds list saved MP4s alongside audio using the shared interview model. A silent video is still playable. When audio is available, the existing transcription flow asks for confirmation before sending audio. Keep the original video local and available if transcription fails. Confirming deletion in video detail removes local audio and transcription data as well as the video. Shared exports and service copies remain separate.

On internal iOS builds, **Library → Camera video → Transcribe audio** prepares an audio copy on demand for both new and previously saved takes. A leading gap before continuous AAC audio becomes the subtitle offset. The copy ends within the movie’s playback range. Reopening reuses the existing audio and transcript. [Native regression](../modules/recorder-interview/apple-tests/test_movie.py)

The iOS camera path uses native passthrough to disk for up to four hours and 512 MiB of extracted audio. The original video's size does not count toward that audio limit. Free, Pro and direct OpenAI submission retain their respective limits.

## Before writing code

Describe the action, who can use it, the expected result and what survives failure, retry and offline reopen. Name the shared TypeScript owner and the normal entry on each platform. Start from the [product promise](../README.md#product-promise-and-release-status), [owner decision](https://github.com/innosage-llc/innosage-labs/issues/139#issuecomment-7230177960) and the relevant approved feature scope.

| Share the decision | Adapt where the platform requires it |
| --- | --- |
| Visibility, enabled state, validation, transitions, success and error meaning | Native controls, navigation, keyboard, focus and accessibility conventions. Reuse a common control where it fits. |
| Recording identity, original vs. edit, commit, recovery and deletion semantics | Picker, microphone, decoder, local storage, secret store and share destination |
| Explicit consent, service eligibility, request semantics, operation identity, retries and cleanup | Streaming, HTTP transport, browser locks, cancellation primitives and OS background work |

Adapters report facts and perform system operations. Keep policy in one place so the control and its handler agree. Follow the platform’s interaction and accessibility guidelines. Verify the actual component, installed SDK and entry path. Keep capture and playback ownership independent of screen remounts. Avoid new abstractions until an existing feature needs one.

Preserve build, origin and service restrictions. Consult [build configuration](../app.config.js), [public profiles](../eas.json) and [recovery tests](../ServiceConfig.test.mjs) for the current scope. Opening a recording or importing media must never submit it. A recovery check uses the original operation. Never resend audio to achieve parity.

## When a behavior changes

Update its row and tests together. Record the expected outcome here and attach actual results to the change. A missing implementation is a **gap**. An unrun journey is **unverified**. A new **approved exception** needs a linked product decision with evidence, affected users, fallback and revisit condition. Preserve the existing scope until approved. When a platform lacks an API, first look for another way to deliver the same outcome.

| Outcome and owner | Android entry | iOS entry | Web entry | Expected result |
| --- | --- | --- | --- | --- |
| [Video transcription](../importedVideoAudio.web.ts) · [browser check](../scripts/verify-smaller-video.mjs) | Camera video → Transcribe audio | Camera video → Transcribe audio (internal) | Library → imported video or smaller copy → Transcript → Transcribe audio | Open existing and new videos in the recording workspace. Extract on request, apply plan limits to the audio, send only verified audio and save results under that recording. Offer Download audio on Web after extraction. Failures preserve the movie. |
| [Smaller video](../smallerVideo.web.ts) · [browser check](../scripts/verify-smaller-video.mjs) | Original export only | Original export only | Library → imported video or saved camera → Smaller video → Create smaller video | Save the imported original even if the source moves. Default to Balanced. Preserve timing and resolution, show size changes and open a separate saved MP4. Cancelling or failing to save leaves no partial row. Both items reopen, share, transcribe and delete independently. |
| [Send to AI](../meetingPackage.ts) · [tests](../meetingPackage.test.mjs) | Library → Camera video or recording actions → Send to AI | Library → Camera video (internal) or recording actions → Send to AI | Library → recording actions → Send to AI | Choose originals, available documents and optional frames locally. Preview and share the selection, or save files. Retain choices on rejection. Never upload, analyze, delete or transcribe as a side effect. Reopening builds a new selection from saved data. |
| [Camera mode](../videoSession.web.ts) · [browser check](../scripts/verify-browser-camera.mjs) | Record → Add camera, rear camera only (Android 10+, GitHub Release and Preview) | Record → Add camera, camera only (internal TestFlight) | Record → Screen + camera on desktop, Camera on mobile | Start after preview. Android saves at five minutes. No change to Play or public App Store builds. Black camera until deliberate resume. Desktop keeps recording the screen and chosen sound. [Check hidden-tab motion](../scripts/verify-background-recording.mjs). Prefer H.264/AAC MP4 like native, retain WebM fallback and prior originals. Loss of sharing pauses the take and closes devices. Keep one local Library item with audio and the original video(s), reuse its ID and bytes on save retry, allow offline download after reopen. No automatic submission or mobile screen recording. |
| [Library Import](../libraryImport.ts) · [#146](https://github.com/innosage-llc/innosage-labs/issues/146) · [tests](../libraryImport.test.mjs) | [Library → Import audio → system picker](../App.tsx) | [Library → Import audio → Files](../App.tsx) | [Library → Import audio → file chooser](../App.web.tsx) | One picker. Quiet cancel. Reject malformed or undecodable M4A. A failed write leaves no row. Retry saves one original with the same bytes and ID after offline reopen. MP4/MOV keep extracted audio and movie timing. |
| [Library order](../ui/recording-display.ts) · [tests](../ui/libraryHandoff.test.mjs) | Library list | Library list | Library list | Newest first, unknown dates last. Break ties by stable recording URI on every platform. |

**[Large video import](../subtitleVideo.ts)** ([tests](../subtitles.test.mjs)) reads MP4/MOV by range on all three platforms. Stream the single supported AAC track to a temporary file (or browser storage chunks), verify playback and publish only the audio and movie timing. No product cap on source size, extracted bytes, duration or packet count. The picker may copy the original on mobile; temporary and final copies need free space, and media indexes still need memory. Cancellation or a failed write leaves no Library row. Import never submits audio. On explicit submission check the saved audio against the selected tier, not the source movie. A limit rejection leaves it playable offline.

For example, a new Rename action belongs in each Library. Change the display name once in shared logic. Preserve the recording ID, audio, saved edits and results. Each platform can place the action in its usual menu.

## Isolated experiments (not release behavior)

[Single-phone MCP evidence demo](../android-mcp-demo/README.md) is an Android-only debug experiment with one synthetic fixture. It does not change the shared Send to AI owner, production Android, iOS or Web. Account eligibility, Android tunnel polling and model-visible evidence in stock Android ChatGPT must be verified separately; the manual Send to AI path remains the fallback.

## Verification and review

1. From `examples/ai-recorder`, run `npm run typecheck` and `npm test`. Give each changed outcome common synthetic examples, including failure and recovery. Check [platform resolution](../platform.test.mjs) and the [mounted action](../../../scripts/recorder-gate/import-test/observe.mjs).
2. Use the [local pre-merge workflow](../../../scripts/recorder-gate/README.md). Reuse each release artifact for the focused journey. A startup pass alone leaves feature behavior unverified. Keep emulator, simulator, browser, physical-device and service evidence separate. Use local fixtures without personal recordings or live provider calls.
3. Report Android, iOS and Web separately as **verified**, **unverified**, **gap** or **approved exception**. Link each to exact-revision evidence or its decision. State any remaining risk. Never infer release or service permission from shared code.

After five feature changes, review repeated corrections, follow-up ports, exceptions and slow checks with the maintainer. Turn reproducible mistakes into tests. Edit this guide when the decision was unclear and remove obsolete exceptions. Keep parent routing files short.
