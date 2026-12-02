# Browser voice profiles

State: EXECUTING

- Exercise the pinned CAM++ model on Chrome with consent-free synthetic engineering inputs.
- Reuse the established account scope, matching policy and verified turn ranges.
- Preserve the pending web transcription work. Track precisely what the standalone checks and product entry points demonstrate.

## Local browser inference (real CAM++, Chrome 158)

Verified model SHA-256 e6af4d4c444f3dab01d991bb9b7d5af98eb979e329f6c8880a19d5553561ed25. The standalone browser Worker loaded the two pieces and sherpa-onnx WebAssembly from the same loopback site, computed five 192-float embeddings and made no external requests. Timings for the second run were 607 ms cold, 92–101 ms for short warm clips and 394 ms for the 14.84 s guest excerpt.

The tests enrolled macOS Samantha and Daniel synthetic voices and scored independent text from each. Correct cosine scores were 0.893 and 0.904. The independent CC-BY 4.0 LibriSpeech guest stayed unknown (maximum 0.526). One extra synthetic Karen guest produced a false suggestion of Samantha (0.764 versus a 0.75 minimum). User confirmation is essential. This small check does not establish general meeting accuracy.

The independent guest is Garth Comira reading *Ashiel Mystery*, chapter 2, LibriSpeech SLR12. File SHA-256 a284612b46af0535f7e1873758c4387bb8369f6dbbe192ffdec1f171108f98dd. [Source and license](https://librosa.org/data/audio/5703-47212-0000.txt).

From examples/ai-recorder, run `node scripts/prepare-browser-voice.mjs "$RECORDER_LOCAL_VOICE_ASSETS"`, then `node --experimental-transform-types scripts/verify-browser-voice.mjs public A-enroll.wav A-query.wav B-enroll.wav B-query.wav guest.wav`. The verifier needs Chrome and ffmpeg and accepts local fixture files only. Model and licensed runtime binaries are prepared for export from the checked source and installed lockfile. The Worker does not accept audio URLs.
