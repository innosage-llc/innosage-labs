# Recorder Web meeting audio

The public web transport was deliberately disabled. Labs #207 extends the existing Record and Library views with two-source local audio capture. The user can listen through headphones while Recorder mixes the shared meeting sound and their microphone. Continuous Recorder's audio-format selection and Web Audio mixer informed the implementation. Browser files follow the origin and Blob layout in the existing browser parity work.

Verify a generated microphone tone and a separate WebRTC receiver tab in desktop Chrome. Check one audio stream, both tones, device release and playback after a browser restart. Separately check no-audio sharing, cancellation and denied or disconnected microphones. Physical Bluetooth routing and selection in the system sharing picker are Founder acceptance items on public Staging.

Local Chrome 158.0.8127.37 passed through Record → Stop → Library → restart → playback/download. The downloaded AAC contained one audio stream. The 431 Hz mic and 883 Hz remote markers both exceeded the unrelated control tone. Cancellation, absent output, denied microphone, interrupted capture, narrow unsupported fallback and track cleanup have separate checks.

Independent review found that a failed browser storage write left the only audio copy vulnerable to replacement or tab exit. Recovery now retains the encoded audio, guards leaving and new capture, offers a download, and releases the buffer when the person confirms saving it. Chrome verified forced-quota recovery through a second real capture and the same normal two-source playback check.

An empty browser Library now directs the user to Record. The real browser check starts in this empty state before exercising capture, recovery, restart and playback.

The candidate passed all three platform startup gates on Mac Studio after the other jobs released their disposable simulators. A 90-second Chrome recording preserved both sound sources at seconds 2, 45 and 87 and played after a browser restart. The merge guard then observed that Labs #210 had advanced main. The integration keeps #210's native iOS controls and reapplies the existing browser recording guidance and empty Library state. Requalify the combined revision before Staging.

Labs #211 then advanced the shared base with an unrelated example. The Recorder source is unchanged by that integration. The final review and merge gate bind both the new head and main.

On public Staging, the page-load performance beacon and browser check produced two Cloudflare POSTs before any audio capture. The verification script now starts observing writes after initial navigation settles and before the first capture gesture, after asserting zero prior capture calls. Every write during recording, saving and recovery still fails the check. The live Chrome test saved one audio-only AAC file with both independent signals, played it after a cold process restart and verified the storage-full recovery path. Only verification tooling changed.
