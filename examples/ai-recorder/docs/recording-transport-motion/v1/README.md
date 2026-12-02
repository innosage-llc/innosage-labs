# A4 recording button · Shape morph v1.0.0

The product owner approved this motion for the Record screen on December 2, 2026. The design ID is `recorder.transport.shape-morph@1.0.0`. Use this version to compare Android, iOS and web implementations wherever recording is available.

[Try the interactive reference on staging](https://recorder-staging.innosage.co/design/recording-transport-motion/v1.0.0/) · [Read the exact parameters and state rules](motion.json)

## Review the button

Tap the circle to start, then tap the square to stop. The **1×** setting shows the approved timing. **¼×** reveals how the corners move. **Reduced motion** switches the symbol immediately and keeps the pressed fill. The single-file [browser player](preview.html) also works offline after download and simulates capture and saving.

| Event | What the user sees | Duration |
| --- | --- | --- |
| Finger down | The face and glyph shrink together to 96%. The touch target stays 96 × 96. | 100 ms |
| Release or cancel | The face returns to full size. Releasing inside dispatches the action immediately. Releasing outside cancels. | 120 ms |
| Capture begins | The centered 56 × 56 circle, radius 28, becomes a 50 × 50 square, radius 5. | 160 ms |
| Save succeeds and the recorder returns to idle | The square becomes a circle again. The recorder supplies the saved confirmation. | 140 ms |

The face uses `cubic-bezier(0.23, 1, 0.32, 1)`. The glyph uses `cubic-bezier(0.77, 0, 0.175, 1)` in both directions. Geometry is expressed in dp on Android, points on iOS and CSS pixels on web.

The [checksums](SHA256SUMS) identify the self-contained publication player and the approved JSON contract. The player runs locally without third-party scripts or microphone access. To verify a downloaded copy, run `shasum -a 256 -c SHA256SUMS` in this folder.

## Implementation checks

- Let the recording session drive the symbol. Keep the dim circle during a start request and the dim square during a save. Ignore additional activations while busy. The player's simulated 120 ms start acknowledgement and 250 ms save delay are for demonstration only.
- On denied permission or a failed start, show the idle circle and the session error. On a failed stop, follow the recorder's actual state. A failed save returns to idle with an error. Show saved feedback only on success.
- Check light and dark appearances, pointer cancellation, accessible activation, the fixed hit area and the system reduced-motion setting. On web, apply the available or unavailable appearance according to the browser's actual capture capability.
- For a later motion change, version the updated player and JSON together. Link implementations to the reviewed Git commit so an earlier approval can be reproduced.

[Existing recording control](../../../ui/RecordingTransport.tsx) · [Capture session](../../../captureSession.ts)
