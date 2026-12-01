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

Independent review identified two cached-data gaps. Selected recording
deletion now removes interrupted versioned summary writes and attributed
Markdown share attachments. Old untracked ephemeral shares still age out
through the existing expiry policy. Native Release simulator verified the
confirmation identifies the chosen recording and Cancel preserves both
synthetic recordings. On-device confirmed deletion remains a release check.
Deletion also removes an associated Stop marker from the recording's pending
capture directory. This prevents a spent marker left by a prior publication
from being treated as a missing recovery after the audio is deleted.
