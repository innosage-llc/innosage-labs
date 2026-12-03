# Recorder Library metadata

Use the approved shared row layout for Android, iOS and web. Group local recorded time and duration under the filename. Keep a clock distinct from an audio note and reserve the row as one activation target. Remove unavailable pairs and wrap groups together.

Format Library durations as hours, minutes and seconds. Use the local capture start for unnamed M4A filenames. Preserve audio formats, imported names and storage identifiers, including when two captures have the same displayed second.

Native capture records its actual start and capture-local filename beside the eventual Library file. The same metadata survives recovery of the audio. If writes cannot persist the metadata, the committed audio stays available with a stable timestamp filename derived in UTC from its storage key. Browser records carry the capture timestamp independently of import or copy time. Unlabeled legacy browser rows may be copies and omit the unverified time.

An older cached share stays reusable when there is insufficient space to copy the audio under the new display name. The original cache key identifies the recording even when its optional owner marker is incomplete. A browser copy retains its place in newest-first order and continues to display the source capture time when known.
