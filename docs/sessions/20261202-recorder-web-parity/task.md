# Recorder Web Settings and transcription

Work toward Labs #214 using Android and #35 as the product reference. Public Staging had a playback-only Library, a mobile-only key manager and a recording notification on Settings.

This increment uses the existing browser database and the shared mobile transcript screen. Service credentials and job recovery state use browser-local encrypted storage. Opening a recording, changing the service or viewing a saved transcript does not send audio. Older WebM meeting recordings retain their compressed audio samples when prepared for the service. The desktop and narrow Settings layouts and ordinary Chrome import, explicit Free submission, saved edit, original and reload were exercised locally with synthetic speech and a controlled service. The format regression compared the audio packet hashes using ffmpeg.

Infra #213 and Draft #4204 own the actual Free and Pro website origins. Live public Staging transcription, live Pro and browser-local voice profiles require separate evidence. Production site promotion remains pending the Founder's review of the Staging release.
