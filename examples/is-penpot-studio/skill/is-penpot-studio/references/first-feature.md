# Field Notes from a blank project

Use this example to design the first feature of a phone app for trail crews.
The feature lets a crew member save a short observation while offline.
Use the [app design workflow](app-design.md) and a test project you can edit.

## Request

> Use Penpot Studio to design the first Field Notes feature in the connected
> test project. Create the file **Field Notes** and design for a 390 × 844
> phone viewport. A crew member starts with an empty notes list and saves an
> observation while offline. Use the title “Harbor walk” and the text
> “Check the loose trail marker near the west gate.”
>
> Show the empty list, note form, saved list and a save failure with the
> draft kept. Let the crew member retry from the failure state. Keep one
> direction with a light paper surface, dark green text and one pine-green
> primary action. Use a distinct error treatment with a text explanation.
> Create a clickable prototype and a short handoff.

## What to see in Penpot

- `00 · Start here` links to the `Save a note` feature page.
- **Notes · Empty** shows where notes are saved and offers **New note**.
- **Note · Draft** shows the sample title and observation, and offers **Save note**.
- **Notes · Saved** shows the new note and confirms it is stored on the device.
- **Note · Save failed** keeps the title and observation visible and offers **Retry save**.

In View mode, choose **Save a note** in the flow picker. **New note** opens
the sample draft and **Save note** opens the saved list. Choose **Retry a
failed save** to start at the failed state. **Retry save** opens the saved
list with the same sample note. These links model the interaction. The
running app still needs tests for saving and recovering from a real failure.

## Handoff

Link the four editable boards and the two prototype entry points. Note that
the failure keeps the draft visible, identify the primary action on each
screen and record the viewport. Report the checked paths and the runtime
storage behavior that remains to be verified. Use option 4 to implement the
chosen design when requested.
