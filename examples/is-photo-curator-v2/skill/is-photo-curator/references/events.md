# Event planning

Use the current curation-begin items. Each primary number belongs in exactly one scene. Group by local day, visible activity and continuity. Use time and location as supporting signals. Never combine different local days. Give each event a title and each scene concrete advice. Example shape for two primary items:

    {"events":[{"title":"Morning walk","summary":"A walk across the bridge","idea":"Exploring the river","scenes":[{"title":"Bridge","numbers":[1,2],"advice":"Keep the wide view and the close portrait together"}]}]}

Inspect every candidate sheet and nearby previews. Candidate numbers are separate. Account for each once in an event's related list with candidate, title and advice, or in unmatched with candidate and reason. Do not link unavailable previews. Use the returned instructions for distinct clip events.

When reusing existing_events submit reuse_events:true and links with event, candidate, title and advice instead of events. On recheck include the current recheck_token and inspect the newly numbered candidates. Include review_token when supplied. If coverage fails reconcile missing or repeated numbers against the current list and retry the same batch.
