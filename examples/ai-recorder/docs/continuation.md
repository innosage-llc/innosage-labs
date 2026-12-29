# Continuing a saved recording

Open an audio recording or camera take in Library. Choose **More → Continue recording**. Check the title, original mode and elapsed time before you start. The camera still requires its own controls. Use Stop to return to the item or discard this attempt. On Android use Back during a camera take to reach Discard. On iOS use the camera close button.

The original remains the owner. Each dated interval seeks on the full recording clock and opens that session’s transcript, revisions and jobs. Transcribe an untranscribed interval explicitly. For a completed transcript, **Transcribe session N again** creates a separate audio-only item from that session. Review the new item before sending. Its edits and markers belong to that copy. A summary for an earlier interval excludes newer sessions. Markers use the combined clock. Exported subtitles for the selected session use the same clock. Share audio or video from the detail page for the full recording. A screen and camera download contains two synchronized views, each covering every session.

**Send this session to AI** packages only the selected session’s original media and documents. Frame and subtitle times inside that package are relative to the session. On WebCodecs-capable browsers, JPEGs use the selected source’s presentation timestamps. A paused camera produces a black frame while a paired screen can keep moving. Both **Share files** and **Download files** check the saved version and selected source again before handoff. If a different tab saves another take, reopen the item and reselect the session. If a source is missing, use the full recording action separately to keep a copy of the combined playback.

Close or reload all earlier Recorder tabs before trying a new version. An already open older player can retain cached audio and text after deletion.

## Storage and recovery

- The shared timeline validates identifiers, durations and the expected previous take. It never derives playback time from the wall clock.
- Native capture reserves an identifier before recording. A durable intent joins the stopped take to its owner. A new render and a separate publication record commit only after media validation. Original files and documents remain under their own identifiers. A stopped session awaiting publication can be retried from Library.
- Web saves each source once under its owner’s dotted key range in IndexedDB. A pending reference protects the stopped take until the final transaction checks the attempt and previous tail, publishes the combined media and timeline, and clears the reference. This keeps earlier sources readable in WebKit and lets older tabs delete all the media together. Reopen detail to retry or discard. Only the selected source audio is eligible for transcription.
- Earlier private web previews could expose a follow-up as a separate row in an older Library. If that source was deleted, its interval stays visible but unavailable. Save the combined recording and use the surviving sessions for edits. Continuing needs all published sources. If the missing source was still pending, choose **Discard this attempt** to clear just the stale reference. A temporary read error leaves the stored media and reference in place.
- The open web player checks the saved generation before replay or transfer and checks again after preparing an export. Deletion closes the detail and releases its player URLs. This cannot recall a file already handed to another app or control a tab still running an older build.
- Joining needs space for the original sessions and a new combined copy. Time and storage grow with duration. Keep the app open during rendering. Closing before the recorder finalizes media can lose the current attempt. On Web the browser must be able to decode the sources and encode a common output using WebCodecs. Original imported videos retain their existing browser audio-verification workflow.

## Offline verification

Run `npm run typecheck` and `npm test`. Export the browser app with `npm run export:web` and serve the exported directory on loopback. With Chrome and FFprobe installed, use a fresh evidence directory.

```sh
node scripts/verify-continuation.mjs http://127.0.0.1:8080 /tmp/recorder-continuation-evidence
node scripts/verify-continuation-isolation.mjs http://127.0.0.1:8080 /tmp/recorder-isolation-evidence
RECORDER_PREVIOUS_EXPORT=/absolute/path/to/previous-export node scripts/verify-continuation-persistence.mjs http://127.0.0.1:8080 /tmp/recorder-persistence-evidence
```

The browser journey uses fake inputs, intercepts service requests locally, checks cancellation and discarded takes, forces a quota failure at publication, reloads, retries and saves another session. It checks original identity, media duration, seeking, markers, retained edits, explicit upload scope and subtitle timing. The mobile viewport uses Chromium. Repeat on a supported phone to assess permissions, backgrounding and hardware codecs.

The persistence check uses FFmpeg, Chrome and Playwright WebKit with disposable persistent profiles. Supply an unmodified prior main export to include cross-version cases. It checks original and joined bytes, actual playback, interrupted changes, damaged preview upgrades and open players and dialogs after another tab deletes a recording. Session transfer checks compare Web Share file hashes with actual ZIP contents, decode two distinct tones, and exercise both sessions, camera and screen views, missing sources, peer deletion and changes during packaging. Web Share and transcription requests stay local to the test.

The isolation check also needs FFmpeg. It seeds two distinct tones on different days. It checks each session’s copy, a saved edit, a marker, a failed save and retry, playback after deleting either item, and simultaneous marker writes in two tabs. It decodes both sides of a downloaded mix of 44.1 kHz mono and 48 kHz stereo in both orders and checks marker times after reload.

On a disposable native test device, save one synthetic item of each kind. Add a marker, stop two follow-ups with a relaunch between them, and pause and resume the camera in each. Force quit during the second combined export. Check that the previous sessions still open. Retry once, reopen, seek on both sides of each boundary, check the original marker and add another. Play the exported file independently. Deny microphone permission on another attempt and cancel. Confirm unchanged media and documents, then make a normal recording and confirm it has its own row.
