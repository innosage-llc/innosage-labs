# Browser voice profiles

State: VERIFYING

- Exercise the pinned CAM++ model on Chrome with consent-free synthetic engineering inputs.
- Reuse the established account scope, matching policy and verified turn ranges.
- Preserve the pending web transcription work. Track precisely what the standalone checks and product entry points demonstrate.

## Local browser inference (real CAM++, Chrome 158)

Verified model SHA-256 e6af4d4c444f3dab01d991bb9b7d5af98eb979e329f6c8880a19d5553561ed25. The standalone browser Worker loaded the two pieces and sherpa-onnx WebAssembly from the same loopback site, computed five 192-float embeddings and made no external requests. Timings for the second run were 607 ms cold, 92–101 ms for short warm clips and 394 ms for the 14.84 s guest excerpt.

The tests enrolled macOS Samantha and Daniel synthetic voices and scored independent text from each. Correct cosine scores were 0.893 and 0.904. The independent CC-BY 4.0 LibriSpeech guest stayed unknown (maximum 0.526). One extra synthetic Karen guest produced a false suggestion of Samantha (0.764 versus a 0.75 minimum). User confirmation is essential. This small check does not establish general meeting accuracy.

The independent guest is Garth Comira reading *Ashiel Mystery*, chapter 2, LibriSpeech SLR12. File SHA-256 a284612b46af0535f7e1873758c4387bb8369f6dbbe192ffdec1f171108f98dd. [Source and license](https://librosa.org/data/audio/5703-47212-0000.txt).

From examples/ai-recorder, run `node scripts/prepare-browser-voice.mjs "$RECORDER_LOCAL_VOICE_ASSETS"`, then `node --experimental-transform-types scripts/verify-browser-voice.mjs public A-enroll.wav A-query.wav B-enroll.wav B-query.wav guest.wav`. The verifier needs Chrome and ffmpeg and accepts local fixture files only. Model and licensed runtime binaries are prepared for export from the checked source and installed lockfile. The Worker does not accept audio URLs.

## Product integration and local evidence

The V1 UI handoff used Antigravity Gemini 4 Neon Medium, medium effort, with six allowed Recorder UI paths. The website uses the same settings and transcript profile panels as Android/iOS. Browser-specific code covers secure storage, microphone capture, temporary playback and the PCM decoder/worker. The authenticated Pro operation carries the digest and verified speaker time ranges through the existing shared client. A content hash mismatch refuses matching.

The isolated Chrome 158 application run used a controlled Pro service on loopback and a genuine CAM++ Worker. The test imported an M4A through Library, consented to enrollment, reopened Settings with a fresh page and verified a non-extractable key plus ciphertext. Browser microphone capture also ran through getUserMedia and MediaRecorder with a synthetic device feed, including playback and confirmed enrichment of that same profile. A controlled microphone denial and cancel both returned to registration. A separate freshly recorded take created a named, consented profile and survived a fresh page. AAC decoding can produce samples just above full scale. Clamping decoded finite PCM to the device audio range fixed a real direct-recording failure during this check.

The saved numbered meeting suggested the enrolled speaker and left an unenrolled audiobook speaker unknown. The test explicitly opted into learning, undid one contributed sample, assigned it again, played an entire verified guest excerpt, created a profile and reopened both saved assignments. A separately submitted copy of the same meeting exposed assign-and-learn again. Identical sampled audio contributed zero duplicates. Altering the disposable recording rejected matching. Changing the ordinary account hid its predecessor's profiles, restoring the account allowed deletion, and deleting the last profile removed its encrypted record and key. Matching, consent, learning, playback and deletion made no external recording or profile requests.

The checked-in UI did not use a private human voice, physical Bluetooth hardware or live Staging. Source binding uses the ordinary speech client and actual audio bytes, while the service response itself was controlled. The separate engine test includes an additional synthetic near-threshold false suggestion. A real meeting accuracy claim requires broader testing.

Package evidence: the exact ModelScope model record declares Apache License 2.0. The npm package @sherpaw/speaker-identification 0.3.0 and sherpa-onnx use Apache 2.0. ONNX Runtime uses MIT. The exported website includes the license texts and attribution. WebAssembly SHA-256 f485670f5a6bd413fa13cec0b876ec942c0fae31fd6f1631c8fb15079ab91788. The model pieces are 16,777,216 and 11,503,923 bytes; the runtime is 12,336,261 bytes. No model/fixture/export binaries are tracked in Git.

Build with Node 24 and npm ci. Use npm run typecheck, npm test, and npm run export:web. A verified offline model cache or RECORDER_LOCAL_VOICE_ASSETS supports the same release build without fetching weights. The controlled product verifier is scripts/verify-browser-profiles.mjs. It accepts the export, a 2–30 second enrollment M4A, an eight-second M4A with the same speaker during seconds 0–4 and a guest during seconds 4–8, and a local evidence folder. The canonical web startup gate uses the same export command and package. Review and release are coordinated by the parent.

The integration branch includes Labs main 58a6ccfeccbc2b70ea75d99ca75f0796402a4228. Every baseline fix from the promoted Free web release was retained. For every path touched by this voice branch, the integration tree was compared byte-for-byte against the functional browser checkpoint before requalification.
