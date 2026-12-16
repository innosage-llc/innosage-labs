# Learn Penpot Studio with Field Notes

Field Notes is a small example app with a library and a note detail screen.
This walkthrough shows what to put in a new Penpot file and where Studio
works when you ask it for a runtime refresh or a design proposal.

## Start a new app file

Create a file named **Field Notes**. Its index can start with just the app
name and links to the design pages you have. Link a runtime page after you
have a verified capture of the running app.

```text
Field Notes.penpot
|
+-- 00 - Start here
|   +-- Library design -------> Library
|   +-- Note detail design ---> Note detail
|   `-- iOS runtime UI -------> iOS - Latest main
|                               Added after the first verified capture
|
+-- Library                     Current design and proposals
+-- Note detail                 Current design and proposals
`-- iOS - Latest main           Screenshots, build and capture date
```

The two design pages are specific to Field Notes. Studio reads the index to
find the right place in this file. The skill supplies the same routing rules
for every app.

## Try two requests

> Capture Field Notes from the latest iOS main commit. Include the empty
> library, the library with a saved note, and the note detail. Use the
> existing iOS snapshot page if there is one.

Studio checks the commit and captures the running app. The first verified
capture gives the index a stable **iOS runtime UI** link. A later capture
updates **iOS · Latest main** in place. Each matching state keeps its board
link. The page shows which build and simulator were used.

> The first action in the empty iOS library is hard to find. Propose a clearer
> version in Penpot.

Studio reads the empty-library screenshot for evidence. It locates the
editable iOS design in **Library**, adds an approved proposal there and sends
you the proposal link with a short explanation.

```text
                         00 - Start here
                                |
                    Read the app's page links
                   /                         \
    Refresh iOS runtime                       Propose a Library change
             |                                         |
    Verify and capture main                    Read the runtime screenshot
             |                                         |
    Update iOS - Latest main                   Add a proposal to Library
             |                                         |
    Return the same page link                  Return the new board link
```

Choose **Learn the Studio workflow with Field Notes** to review these
requests in chat. To design the first feature from a brief, use the
[blank-project example](first-feature.md). For a reproducible Simulator
exercise, use the [Field Notes SwiftUI fixture](https://github.com/innosage-llc/innosage-labs/tree/main/examples/is-penpot-studio/verification).
See [file index and proposal routing](canvas.md#use-the-file-index) and
[latest-main capture](ios-snapshot.md#keep-the-latest-main-page-current) for
the steps Studio follows.
