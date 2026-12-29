# Continuing a saved recording

Open an audio recording or camera take in Library. Choose **More → Continue recording**. Check the title, original mode and elapsed time before you start. The camera still requires its own controls. Use Stop to return to the item or discard this attempt. On Android use Back during a camera take to reach Discard. On iOS use the camera close button.

The original remains the owner. Each dated interval seeks on the full recording clock and opens that session’s transcript, revisions and jobs. Transcribe an untranscribed interval explicitly. For a completed transcript, **Transcribe session N again** creates a separate audio-only item from that session. Review the new item before sending. Its edits and markers belong to that copy. A summary for an earlier interval excludes newer sessions. Markers use the combined clock. Exported subtitles for the selected session use the same clock. Share audio or video from the detail page for the full recording. A screen and camera download contains two synchronized views, each covering every session.

## Storage and recovery

- The shared timeline validates identifiers, durations and the expected previous take. It never derives playback time from the wall clock.
- Native capture reserves an identifier before recording. A durable intent joins the stopped take to its owner. A new render and a separate publication record commit only after media validation. Original files and documents remain under their own identifiers. A stopped session awaiting publication can be retried from Library.
- Web keeps a pending take on the original IndexedDB entry before encoding. A final transaction checks the pending identifier and previous tail, saves the hidden take and updates the owner. Reopen detail to retry or discard. Only the selected source audio is eligible for transcription.
- Joining needs space for the original sessions and a new combined copy. Time and storage grow with duration. Keep the app open during rendering. Closing before the recorder finalizes media can lose the current attempt. On Web the browser must be able to decode the sources and encode a common output using WebCodecs. Original imported videos retain their existing browser audio-verification workflow.

## Offline verification

Run `npm run typecheck` and `npm test`. Export the browser app with `npm run export:web` and serve the exported directory on loopback. With Chrome and FFprobe installed, use a fresh evidence directory.

```sh
node scripts/verify-continuation.mjs http://127.0.0.1:8080 /tmp/recorder-continuation-evidence
node scripts/verify-continuation-isolation.mjs http://127.0.0.1:8080 /tmp/recorder-isolation-evidence
```

The browser journey uses fake inputs, intercepts service requests locally, checks cancellation and discarded takes, forces a quota failure at publication, reloads, retries and saves another session. It checks original identity, media duration, seeking, markers, retained edits, explicit upload scope and subtitle timing. The mobile viewport uses Chromium. Repeat on a supported phone to assess permissions, backgrounding and hardware codecs.

The isolation check also needs FFmpeg. It seeds two distinct tones on different days. It checks each session’s copy, a saved edit, a marker, a failed save and retry, playback after deleting either item, and simultaneous marker writes in two tabs. It decodes both sides of a downloaded mix of 44.1 kHz mono and 48 kHz stereo in both orders and checks marker times after reload.

On a disposable native test device, save one synthetic item of each kind. Add a marker, stop two follow-ups with a relaunch between them, and pause and resume the camera in each. Force quit during the second combined export. Check that the previous sessions still open. Retry once, reopen, seek on both sides of each boundary, check the original marker and add another. Play the exported file independently. Deny microphone permission on another attempt and cancel. Confirm unchanged media and documents, then make a normal recording and confirm it has its own row.
