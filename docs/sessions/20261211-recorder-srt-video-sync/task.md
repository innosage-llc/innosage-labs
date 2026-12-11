# Recorder video subtitle timing

[Hub issue #520](https://github.com/innosage-llc/innosage-hub/issues/520) tracks Recorder subtitle export. The Founder reported a missing opening gap on Recorder Staging Web and requested an Android verification APK.

- Reproduced the Staging Web import, export and reopen using the reported MP4 in a disposable Chrome context with a controlled transcription response. The movie is 12.000 seconds. Its audio track starts at 1.936 seconds and lasts 9.064 seconds. The first spoken cue in the downloaded SRT starts at 2.256 seconds. The previous export omitted the silent boundaries from the subtitle track.
- Preserve the movie duration alongside the remux offset for new imports. Export silent boundary cues when needed and preserve the measured speech times. Existing imports retain their offset and gain a starting cue when needed. A fresh import retains the exact end.
- Independent review caught incomplete duration metadata and transcript overruns. Use track timestamps when the header omits its duration or the file contains movie fragments. Keep cues inside the video when a transcript runs past its end.
- A synthetic fragmented MP4 verifies that a 533 ms header does not cut off cues on a 2,021 ms packet timeline.
- Exercise the video export regression, existing audio and native gates. Deliver Android version code 66 for Founder verification of the original MP4 paired with its SRT.
