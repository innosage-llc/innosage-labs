# Delete the public Recorder transcription guest account

Refs #167, #172 and #173. Requires Infra #211 and PR #212 for Router
destination erasure.

Public iPhone Settings includes a deliberate deletion request and a privacy
policy link. The client stores a pending operation before sending it, retries
against the same guest, and clears the exact identity after confirmed server
completion. Locally saved audio and transcript files have their own lifecycle.

The Gateway fences the guest before returning pending, removes its transcript
rows, and waits for local upload handles to close and the Router to return
destination completion. App tests, 18 Gateway tests and a Gateway/Router
loopback fixture cover the pending, erased, retry and isolation paths.

The loopback fixture used a reserved session without audio. Verify actual
Edge retirement, signed-iPhone interaction, data retention/backup policy,
production capacity, and rollout authority before the public release.
