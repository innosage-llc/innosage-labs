# Recorder transcription page

Reviewed setup, queued status and the saved reader on an iPhone simulator. The original page put the service ahead of job status, showed options after submission and put several actions above the transcript.

The shared route now identifies the audio recipient before submission, updates pending jobs in place and opens a saved transcript at the text. Native and web Back buttons have a spoken destination. Edited revisions retain a separate original. Android retains its native switch, system Back and Markdown file action.

Verification covered the iPhone setup, switches, manual status feedback, return during a check, reopening the result, the unsaved-edit guard, saving and viewing the original. The Android release ran on an emulator and exercised setup, its switch, both return paths and reading. Chromium verified the submit/check/back/reopen/edit flow and service recovery using controlled responses. The test audio and transcripts were synthetic. TypeScript and all 208 Recorder tests passed.

## Long transcript reader

Reproduced the missing commands in the middle of a 797-word synthetic interview on iPhone. The saved reader now keeps Share and More in the top bar, with Edit and Summarize or Open summary in a bottom toolbar. View original and the confirmation-protected repeat action live under More. Android also offers Save Markdown file there. Returning from another transcript view restores the reading position. Sharing on iOS and web now reads the local transcript directly on platforms without an Android Draft store.

Verified first, middle and last passages, Share, editing, summary setup and original on an iPhone 17 Pro simulator. The Android emulator showed the native chooser and the shared layout. Chromium checked fixed positions on phone and desktop widths, the final line, scroll restoration, export contents and saved revisions. The internal iOS verification profile includes the full toolbar and the existing symbol/export checks. Use the archive marker and an Internal Only upload for founder acceptance.

Build 52 used the current main baseline and the reader changes, but did not bundle device Voice Matching. The source keeps the existing **Voice profiles** and **Match speakers** screens. Internal TestFlight now requires the established voice profile inputs and verifies the pinned model in the signed archive. Android internal parity uses the same model in its dedicated release build. The public store profiles keep their existing Production Free settings.
