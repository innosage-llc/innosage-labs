# Design an app or feature

Use this for an editable design from a brief or for the first editable view
of an existing app. Start with the feature the person asked for. Use the
[Field Notes example](first-feature.md) to try the workflow in a blank project.

## Set the scope

Use the person's brief, source and existing design decisions. Confirm the
audience, main task, target platforms and key states. Identify the requested
fidelity and the outcome someone needs to verify. For a multi-screen feature,
map the entry, decision, result and relevant recovery states. Ask about an
unclear destination or a decision that changes the scope.

| Starting point | Workflow |
| --- | --- |
| A brief or sketch | Use the kit's `workflows/brief-to-screen/README.md` for each screen in the journey. Use the kit's design brief for visual direction and acceptance criteria. |
| Existing code or Storybook | Use `workflows/code-to-penpot-sync/README.md`. Read the selected component and styles at a known revision. Measure the running view at the relevant widths when available. Rebuild the editable baseline and report any differences and their effect. |
| Approved screenshots or a runtime page | Read the evidence and its source. Use brief-to-screen to reconstruct the requested view or propose a change. Record behavior or styles you had to infer. Keep the evidence board available. |

Reuse the existing design system and platform conventions. For an empty
file, check for a connected library first. If the design needs new tokens
or components, use the kit's foundations or design-system workflow and its
review steps. Compare alternatives where there is a meaningful design
decision. Use a single direction when the request specifies one.

## Resolve the design destination

1. Follow [Connected tabs](connections.md) and the remote preflight in the
   [skill](../SKILL.md). Resolve the intended team, project and file with
   the verified session. In a file, read its index and existing feature
   pages. Use the confirmed destination and preserve existing baselines.
2. For an authorized new file, resolve the project from the connected
   dashboard. Check the connector's Penpot management capabilities and
   the project's ability to create a file. Follow the kit's
   `shared/penpot-mcp-tool-reference.md` for `project.createFile({ name })`
   and opening that file. Recheck the file and page IDs after opening.
   After an unclear response, look for the file in the same project
   before creating another. A readable dashboard confirms read access.
3. If the file has no page for this feature, add one within the confirmed
   file for the requested design. Use an empty starting page when it fits.
   Read back the new page ID before drawing. In a new app file, add the
   feature link to [the index](canvas.md#use-the-file-index). Use
   [the design page guard](canvas.md#propose-from-a-runtime-snapshot)
   for each design write on the confirmed page. Keep runtime snapshots
   as read-only evidence.
4. If the agent lacks creation, edit or connection access, give the exact
   action needed to reach the intended destination. Deliver the journey
   brief and acceptance criteria in chat so the person can review them
   while the canvas work is pending.

## Build and check the journey

Generate editable boards with the selected kit workflow. Keep the same task
and data across the layouts you compare. Use real content or approved
fixtures. For responsive work, render narrow and wide layouts and check how
navigation, content and controls reflow. For native apps, check the
platform's navigation, input methods and text scaling at the target size.

Apply Studio's [control review](canvas.md#review-interactive-controls) and
the chosen kit's visual and accessibility checks. Inspect rendered exports.
When a prototype is part of the task, link the primary path and applicable
recovery. Walk it in Penpot View mode. When the running app is available,
try a relevant transition at each verified breakpoint. Check focus and
keyboard use where applicable, and record which behaviors were observed
in the prototype or running app.

Use the [handoff guide](canvas.md#implementation-and-review) to return the
design page and board links, platform and viewports, primary and recovery
states, reused system assets, and the decision that shapes the work.
Record what was checked and any behavior still to verify. To change the
app's code, follow option 4 when the person asks for implementation.
