# Recorder transcription page

Reviewed setup, queued status and the saved reader on an iPhone simulator. The original page put the service ahead of job status, showed options after submission and put several actions above the transcript.

The shared route now identifies the audio recipient before submission, updates pending jobs in place and opens a saved transcript at the text. Native and web Back buttons have a spoken destination. Edited revisions retain a separate original. Android retains its native switch, system Back and Markdown file action.

Verification covered the iPhone setup, switches, manual status feedback, return during a check, reopening the result, the unsaved-edit guard, saving and viewing the original. The Android release ran on an emulator and exercised setup, its switch, both return paths and reading. Chromium verified the submit/check/back/reopen/edit flow and service recovery using controlled responses. The test audio and transcripts were synthetic. TypeScript and all 208 Recorder tests passed.
