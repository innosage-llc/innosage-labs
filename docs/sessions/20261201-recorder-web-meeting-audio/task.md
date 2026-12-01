# Recorder Web meeting audio

The public web transport was deliberately disabled. Labs #207 extends the existing Record and Library views with two-source local audio capture. The user can listen through headphones while Recorder mixes the shared meeting sound and their microphone. Continuous Recorder's audio-format selection and Web Audio mixer informed the implementation. Browser files follow the origin and Blob layout in the existing browser parity work.

Verify a generated microphone tone and a separate WebRTC receiver tab in desktop Chrome. Check one audio stream, both tones, device release and playback after a browser restart. Separately check no-audio sharing, cancellation and denied or disconnected microphones. Physical Bluetooth routing and selection in the system sharing picker are Founder acceptance items on public Staging.

Local Chrome 158.0.8127.37 passed through Record → Stop → Library → restart → playback/download. The downloaded AAC contained one audio stream. The 431 Hz mic and 883 Hz remote markers both exceeded the unrelated control tone. Cancellation, absent output, denied microphone, interrupted capture, narrow unsupported fallback and track cleanup have separate checks.
