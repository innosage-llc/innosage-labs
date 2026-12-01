# AI Recorder App Store configuration

Refs #167, #169, #172, #173.

This increment separates the public iPhone release from internal service
selection. The opt-in App Store configuration uses only the existing
allowlisted Production Free guest route. A new or upgraded public build
starts new jobs in Production, reads committed transcripts locally, and leaves
unfinished jobs bound to their previous service.

The public UI offers one recipient disclosure and a deliberate send action.
Internal service and key selection, voice profiles, summary tools, and
Draft/Codex entry points are outside this configuration.

Local typecheck and 174 Recorder tests passed. Signed iPhone acceptance and
the authorized live Production path belong to the release verification.
