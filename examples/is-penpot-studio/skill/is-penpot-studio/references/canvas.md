# Working on the canvas

## Find the decision

Use [Connected tabs](connections.md) to match the person's file link,
selection or last **shared** design note.
Match the intended workspace, file, page and board identity from the link and
live structure. A matching name alone cannot distinguish two revisions. If a
link is stale, look inside the permitted project and surface any ambiguity.
Leave a tab in use by another task alone.

Keep work near the existing feature. In a new file, one page per major journey
with related states grouped by platform usually makes a good starting point.
For larger projects, consider a linked start page and keep a separately shipped
site in its own file. Preserve existing components, theme bindings and prototype
destinations. These organizing suggestions never authorize a migration.

## Compare a decision someone can feel

Identify who will use the result, what just happened and what they should see
or do next. Hold the copy, sample data and size fixed. Vary a consequential
choice such as reading order, density, crop or the primary action. Give the
directions neutral labels and show them together. Avoid coaching the first
choice with a “recommended” badge.

| Format | Try two directions | Check before choosing |
| --- | --- | --- |
| App | After export, make opening this file immediate in one version and starting the next export immediate in the other. | Use the intended viewport. Inspect success, failure and retry. Keep destructive actions distinct. |
| PDF theme | Compare a reading layout with a layout designed for quick reference using the same report. | Apply each to the cover, a typical page and the densest page. Inspect long headings, tables, page breaks and print contrast on a real export when available. |
| Editorial image | Compare a close crop of the subject with a wider scene that explains its context. | Check at feed size with and without the headline. Inspect edge crops and text legibility. Use approved imagery or mark a placeholder. |

Reuse the file's type styles, components and semantic tokens. Equal color
values can serve different roles in light and dark themes. Where a new token
or shared change is needed, use the kit's review process. Build editable
boards in small steps. Inspect actual exports at their intended size for
clipping, overlap and unclear emphasis. Preserve originals when exploring.
For a format the installed kit cannot produce, explain what you can mock up
and leave rendering, image creation or export explicitly pending.

After the user chooses, give a recommendation with one observed benefit and
one cost. Accept a mix or neither. If the person disagrees, keep their choice
and your evidence distinct. If asked to decide for them, label your own choice.

## Leave a reusable note

Include a short note in the handoff. Save it beside the chosen board or in an
existing project document when requested and permitted. Use the person's own
reason. Label pending choices clearly. A note for one product stays local to
that product unless the person asks to reuse it elsewhere.

> **Decision** · Android, single export, success state, [chosen board and revision]
>
> **Why** · Opening the new file is the quickest way to check the export.
>
> **Exception** · In batch mode, keep “Export next” prominent.
>
> **Next check** · A failed export should keep Retry visible until resolved.

Link to the verified board or provide a precise page, board and ID if a link
is unavailable. Include related states and the scoped decision in the kit's
handoff. On a later task, read the note the user shares, test its exception
against the new brief and explain whether it still fits. No cross-chat memory
is assumed.

## Implementation and review

Use the chosen board, platform, size, theme, data and state as a reference.
Resolve conflicting revisions before writing code. For handoff use the kit's
`penpot-document-handoff` when routed there. Follow the target project's own
rules and reuse existing components. Do not silently change other platforms.

Use `penpot-design-to-code-review` for applicable comparisons. Capture the
running result at matching settings when possible. Compare it with the board
side by side, in the reply for read-only reviews or on a permitted comparison
board. Use only approved, sanitized captures. If the bridge cannot import a
screenshot, keep the comparison in the reply.

Check the main action and one failure or edge case in the running product.
A screenshot can show hierarchy but cannot prove button behavior, timing or
navigation. For each meaningful difference, name the location, its effect and
the next decision. A better runtime solution may warrant revising the board.
Keep the source design intact until that change is approved. Report what was
observed, what ran, what could not be checked and where to resume.
