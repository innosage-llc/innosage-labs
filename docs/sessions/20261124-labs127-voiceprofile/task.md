# #127 · VoiceProfile v1 contract milestone

- Own the provider-neutral contract in the existing Recorder; #128 tracks M1.
- Wire examples are synthetic and are not a model-quality claim or service test.
- Node 24.22.2: npm run test:transcript, 42 passed. No remote CI.
- M2 must qualify pinned CAM++/sherpa on isolated staging and exercise configured recovery; M3/M4 provide the actual app and acceptance evidence.
- Preserve accepted Qwen source row order and timestamp points; never synthesize durations or named matches for point ranges.

Android offline correction verification passed for learning, undo, reassignment and cold reopen. The shared assignment and undo handlers now reject queued taps after backgrounding or unmounting.

iPhone recording deletion now discloses retention of previously saved voice profile samples.

## Repeat learning on later transcripts

Feedback on Android 30: after assigning and learning once, a later transcript presented only labeling. A profile's consent is reusable across meetings. The numbered transcript now shows an explicit Assign & learn action for a consented profile whenever the selected speaker has verified audio. The assignment panel explains when only labeling is available. New Pro results retain eligible intervals when overlapping service rows agree on one speaker, while conflicting and unknown overlaps remain ineligible. Existing audio identity and account verification remain in place. Android acceptance uses a same-signer upgrade and two distinct saved recordings for the same voice.

Independent review added regression coverage for zero-length timestamps from another or unknown speaker inside a candidate excerpt. They block coverage but never supply clip duration.
