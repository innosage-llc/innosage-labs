# Recorder Web transcript sharing

A saved transcript's Share action should offer Markdown copy for a desktop or web chat, browser file sharing where available, and a Markdown download. Refs [#144](https://github.com/innosage-llc/innosage-labs/issues/144).

Use a snapshot of the committed revision, including the original if no edit is saved. Keep file and clipboard payloads local until the user chooses a destination. Reuse the Carbon reader toolbar and the existing transcript serializer. Verify through the browser recording-to-saved-reader journey with a synthetic clip and controlled service response.

Chrome 158 passed the real Web reader with a controlled transcription response.
The test checked the complete original, the saved multilingual revision after a
reload, actual clipboard paste into a test composer on a second origin, and two
real downloads with byte equality. Simulated file sharing checked the exact .md
payload during the click and cancellation. No transcript data entered either
destination URL. The macOS link resolves to the installed ChatGPT desktop app.

The reader keeps its existing scroll position when a detached Web scroll view
delivers its final event. Escape dismisses the share dialog inside the reader.
The live service and receiving chat clients were outside the browser fixture.

The Founder confirmed native sharing already meets the need. The prepared
handoff and the detached-scroll guard now run only on Web. Android and iOS
use the same native share commands, transfer modules, and Markdown data as
before. Reuse the existing serializer for the Web handoff.

Pre-merge independent review found two browser edge cases. The share dialog
now captures Escape while a transfer is pending, including when the active
button has lost focus. Web share also reads the committed sidecar directly
from IndexedDB so the first revision saved in another tab is exported.
Chrome covered both cases from the Recorder reader.
