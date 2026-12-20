# Guided video review

Inspect the returned video.evidence sheets, matching visible frames with their timestamps. Use video.context when provided. Consult video-context detail for missing intervals or crops as instructed by the batch. Missing audio cues are unknown. Never invent speech, frame IDs, or events.

Use the current submission_shape and review_token. For video submit decision, selection and overview together. Reference the supplied highlight event and frame IDs, or use null and explain why. Use detail_id and ordered frames for visual picks, and actual cue IDs for sound. Use picks:[] when none qualifies. Overview moments must reference current picks. For selection submit context_reviews only. For overview use items and existing picks without resubmitting selection or revision.

If evidence is stale, repeat curation-step --run <RUN> --begin and inspect the current batch before retrying. Correct the indicated field without resetting saved choices.
