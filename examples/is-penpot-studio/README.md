# Penpot Studio

**English** · [简体中文](README.zh-CN.md)

**Develop your eye for design with an AI agent. Pick a direction in Penpot before you code.**

Penpot Studio is an InnoSage skill for indie developers, built on the official [Penpot AI Kit](https://github.com/penpot/penpot-ai-kit#readme). Compare two ideas on one infinite canvas. Choose first, then hear your agent’s take on the trade-offs. Keep your reason beside the chosen board so the next agent can build from it and compare the running app with your design.

## How to use it

Paste this sentence into Codex where it can run commands on your computer. Use the same prompt for the first install and future updates.

```text
Follow https://raw.githubusercontent.com/innosage-llc/innosage-labs/main/examples/is-penpot-studio/llms.txt to install or update Penpot Studio and all required dependencies, verify the setup and show me the menu in this chat.
```

Codex previews the changes, installs the official Penpot AI Kit and reads the menu from the installed skill. Studio uses **remote Penpot MCP** for all canvas work. Sign in through Codex if prompted. You can try **1** or **10** before connecting a design file.

1. Practice with AI Recorder
2. Compare two designs
3. Refine an existing design
4. Build from a chosen board
5. Review the result against the design
6. Update Penpot Studio and all required dependencies
7. View Penpot connections
8. Capture an iOS app in Penpot
9. Capture an Android app in Penpot
10. Learn the Studio workflow with Field Notes
11. Design an app or feature
12. Capture fixture-driven web app states in Penpot

Reply with a number. Later, type `$is-penpot-studio` to reopen the menu or go straight to a task like “Use Penpot Studio to compare two layouts for this monthly report.” If the skill doesn’t appear in the [Codex skill list](https://developers.openai.com/codex/skills/), restart Codex.

The prompt uses `main`. To try a pull request or a local copy, give Codex the GitHub folder link or local path and ask it to follow [llms.txt](llms.txt) from that exact revision, then show the menu.

## Design an app or feature

Choose **11** for a new app or feature, or to build an editable Penpot design from an existing app. Share the main user journey, target platform and the source you have. For a new file, connect the intended Penpot project. For an existing app, include the view or component and the code or Storybook reference. [App design workflow](skill/is-penpot-studio/references/app-design.md)

Try a complete first feature in a blank project with the [Field Notes design example](skill/is-penpot-studio/references/first-feature.md).

## Capture the current app UI

Choose **8** or ask **Use Penpot Studio to capture the empty inbox, populated inbox and offline retry from my iOS app's latest main.** Use a Mac with Xcode and a runnable Simulator build, or supply verified Simulator screenshots and their build details. Studio links **iOS · Latest main** from the file index and refreshes it in place. Proposals go to the corresponding feature design page. [Capture guide and Recorder example](skill/is-penpot-studio/references/ios-snapshot.md)

Choose **9** or ask **Use Penpot Studio to capture Android from latest main. Include Record, an empty Library and playback.** Run the build in a dedicated Android emulator or supply verified captures and their build details. Studio links **Android · Latest main** in the same file and refreshes it in place. [Android capture guide and Recorder example](skill/is-penpot-studio/references/android-snapshot.md)

Choose **12** to capture real browser states from synthetic fixtures, publish them to **Web · Latest main**, and refresh the same boards. For an audit, separate observed, replayed and uncovered states; capture motion as timed stills with a reduced-motion check. [Web capture guide](skill/is-penpot-studio/references/web-snapshot.md).

Choose **10** for a short walkthrough of both requests from a new app file. [Field Notes how-to](skill/is-penpot-studio/references/field-notes.md)

Try two builds with the [Field Notes SwiftUI verification fixture](verification/README.md).

## Why I made this

I’m the founder of InnoSage. I work with AI agents every day, from building apps to laying out PDFs and making illustrations for articles.

When I’m building solo, I write the brief and I’m also the one who reviews the work. The skill I want to practice is going one step beyond “I like this version” to explain what it makes easier for the person using it.

So when I say “let’s go with this one,” I want to leave a sentence beside the design explaining why. It gives the next agent somewhere to start. I can also look back and see which decisions held up in use and which ones just looked good at the time.

I’ve collected the practices I use at InnoSage in `$is-penpot-studio`. If you already code with AI and want to develop your own eye for design, try this small judgment call.

## Where did my recording go?

These are real Android screenshots from an earlier iteration of AI Recorder. Where does your eye go first in each one?

| Before | After tapping View in Library | Five seconds later |
| --- | --- | --- |
| <img src="https://raw.githubusercontent.com/innosage-llc/innosage-labs/6ac49f44847fd1f9508e7feb14a7f15975eb1f5c/examples/ai-recorder/docs/library-handoff/before/05-library.png" width="210" alt="A full-width purple Import audio button dominates the old Library"> | <img src="https://raw.githubusercontent.com/innosage-llc/innosage-labs/6ac49f44847fd1f9508e7feb14a7f15975eb1f5c/examples/ai-recorder/docs/library-handoff/after/05-highlight.png" width="210" alt="An outline and a label identify the newly saved recording. Play is still available."> | <img src="https://raw.githubusercontent.com/innosage-llc/innosage-labs/6ac49f44847fd1f9508e7feb14a7f15975eb1f5c/examples/ai-recorder/docs/library-handoff/after/05-library.png" width="210" alt="The highlight has cleared. The recording stays in place."> |

The most prominent thing in the old Library was **Import audio**. But if you’ve just recorded a meeting, the first question on your mind is probably “Did I get it?”

In the revision, **View in Library** takes you to the exact recording you saved. A label and outline draw your eye to it for five seconds, then disappear. You decide when to press Play.

**Let the action someone just took guide what you emphasize next.** In an empty library, Import audio might deserve the most prominent spot again.

[See the original captures, code revisions and test results.](https://github.com/innosage-llc/innosage-labs/blob/6ac49f44847fd1f9508e7feb14a7f15975eb1f5c/examples/ai-recorder/docs/library-handoff/README.md) The library grew during testing.

## How to work with your agent

1. **Compare the trade-offs.** Put two approaches to the same task side by side. Pick one for yourself before asking the agent which it recommends, who benefits and what takes an extra step. You can reject both.
2. **Give your coding agent a specific design.** Note the platform, key states and reason for your choice beside the selected board. Link to that board when you ask the agent to implement it.
3. **Bring the result back to the canvas.** Compare the design with a screenshot of the running app. Try the interaction. If they differ, decide whether to fix the code or update the design to reflect a better solution you discovered in use.
4. **Give the next session a starting point.** Keep one example, one reason and one exception. Share that page with your next agent so it can apply the lesson or explain where it breaks down.

For a PDF theme, put the cover, a typical page and the densest page side by side. Do the same type sizes and spacing hold up across all three? For an article, shrink the cover options to the size they’ll appear in a phone feed. Which one still gets the idea across?

## Try it on a different problem

Open a blank Penpot file, choose **2** and try this brief. You can do the exercise without access to any InnoSage files.

> I’m building a PDF export tool. People often lose track of the file they just exported. Show me two designs side by side in Penpot using the same content. Make one easy for someone who wants to open the file immediately and the other easy for someone exporting a batch. Let me pick first, then tell me which you’d recommend and why. Hold off on code.

Once you’ve chosen a direction, try the next step in a project you can run.

> Write down my reason beside the chosen board. Implement that version and compare a screenshot of the running app with the design. Try a failed export too. Can the user still find the retry action? Tell me what you couldn’t verify.

A success message can fade away. Should an error that needs attention do the same?

## What you need

InnoSage maintains Penpot Studio. Setup checks Git, Node.js 22 or later and the official [Penpot AI Kit](https://github.com/penpot/penpot-ai-kit#readme) and installs the skill in `~/.agents/skills/is-penpot-studio/` for your account. Choose **6** to check and update the required components through the same guide.

Choose **MCP → Connect** in each [Penpot tab](https://help.penpot.app/mcp/#working-with-multiple-files) you want to use. You can start at the team dashboard, in a project or in a design file. Studio uses [remote MCP](https://help.penpot.app/mcp/#remote-mcp-in-3-steps). Choose **7** for a read-only summary of what each tab can access.

You can also ask directly. Try “List the files in my Recorder project” or “Compare the open Recording and Library designs.” Studio matches the names and asks which one you mean if several fit. If a tab goes to sleep, bring it to the foreground and retry.

Coding needs access to your project. Testing needs a runnable build. For PDF layouts and editorial images, check the actual export before signing off on the result.

The kit provides workflows for [building screens from a brief](https://github.com/penpot/penpot-ai-kit/blob/main/workflows/brief-to-screen/README.md), [documenting a handoff](https://github.com/penpot/penpot-ai-kit/blob/main/skills/penpot-document-handoff/SKILL.md) and [reviewing a design against code](https://github.com/penpot/penpot-ai-kit/blob/main/skills/penpot-design-to-code-review/SKILL.md).

I’ll keep adding practices that earn their place in real InnoSage projects. Each one will come with a problem, a comparison and an exception so you can decide what fits your own product.

## Verify the example

From this directory, run `node --test`. The tests use simulated Penpot tabs and temporary homes to check connection states, installation, repeat runs, updates, both menus and protection of local changes. If setup finds a modified or unmanaged copy, it stops so you can compare your files with the [packaged skill](skill/is-penpot-studio/SKILL.md).

We tested global and project installs of Penpot AI Kit 0.7.0 for Codex in temporary directories on macOS. We verified an open page and separately checked a team dashboard and a project connected at the same time. To repeat the two-tab check, connect both dashboards and choose **7**. Look for the team name and the project's file count. Both tabs should stay where they are. This check covers read access.
