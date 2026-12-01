# Delete a selected iPhone recording from Library

Refs #167 and #171.

A native destructive confirmation identifies the selected recording. The app
pauses its playback, records the deletion before modifying data, removes local
job metadata and companion files, and deletes the audio last. It resumes an
interrupted deletion on launch. Recorded export copies carry a source marker so
the app can clean its own audio-share cache without removing another recording's
copy. External copies and server-retained data have separate lifecycles.

Check cancellation, exact ownership and post-relaunch behavior with synthetic
fixtures. On-device and real recipient checks are separate from filesystem mocks.
