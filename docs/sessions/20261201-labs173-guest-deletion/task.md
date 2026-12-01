# Recheck Recorder guest access before transcription work

Refs #167 and #173. Related Infra #211.

Authorize requests before reading an audio body and recheck the guest inside
the serialized job transition. A guest revoked while the request was streaming
cannot start work or reopen a cached result. This is a prerequisite to durable
guest erasure. It does not initiate account deletion or claim Router cleanup.

All 16 tests of the local Gateway suite passed with a mocked Router.
