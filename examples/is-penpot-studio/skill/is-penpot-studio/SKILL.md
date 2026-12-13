---
name: is-penpot-studio
description: Use Penpot Studio to practice design judgment with an agent, compare or refine app screens, PDF layouts and editorial images on a Penpot canvas, implement a chosen board, or review a running result against it. Also handles the Penpot Studio menu, setup, updates and connection checks.
---

# Penpot Studio

## Open the menu

For a bare `$is-penpot-studio`, “Penpot Studio”, “menu”, “菜单”, help, or the final
step of setup, show the title and **one** menu in the user's language. Translate
the labels if needed, preserving the numbers. Wait for a choice. Simply opening
the menu makes no network call, checks no files for updates and edits nothing.

A task in the request takes precedence over the menu. Accept a number as a
selection in the context of this menu, or as an explicit argument to the skill.
Keep other numbers such as a variant choice, a size or an export count in context.

### English

```text
Penpot Studio

1. Practice with AI Recorder
2. Compare two designs
3. Refine an existing design
4. Build from a chosen board
5. Review the result against the design
6. Update Penpot Studio and all required dependencies
7. Check the Penpot connection

Reply with a number or describe your task. Try 1 without a Penpot connection.
```

### 简体中文

```text
Penpot Studio

1. 用录音案例练眼力
2. 并排比较两个设计方案
3. 继续迭代已有设计
4. 按选定的设计稿写代码
5. 对照设计稿检查实际效果
6. 更新 Penpot Studio 和全部必需依赖
7. 检查 Penpot 连接

回复编号或直接说你的需求。还没连接 Penpot 也可以先试 1。
```

## Routes

1. **Practice.** Read the [Recorder exercise](references/recorder.md).
   Give the choice first. Wait for the person's reasoning before the reveal.
   Use the offline text if the images are unavailable. No MCP, project or setup required.
2. **Compare.** Read [Working on the canvas](references/canvas.md). Identify the
   audience and the next action. Compare two genuinely different approaches to
   the same content at the intended size. Let the person choose first unless
   they asked for your recommendation now. A clear direction can skip comparison.
3. **Refine.** Use the [canvas guide](references/canvas.md) to locate the existing
   board, confirm which decision still applies and change one important thing.
   Keep the baseline available for comparison. Return the exact board and next test.
4. **Implement.** Use the [handoff guidance](references/canvas.md#implementation-and-review).
   Work from the selected revision, states and platform in the requested project.
   If the project is unavailable, deliver the handoff and say what is blocked.
   A request for design alone does not authorize implementation.
5. **Review.** Follow the [same comparison](references/canvas.md#implementation-and-review)
   using a runtime screenshot or real export and the chosen reference. Report
   observed differences and untested behavior separately. Review alone is read-only.
6. **Update or install.** Follow the current [Studio setup guide](https://raw.githubusercontent.com/innosage-llc/innosage-labs/main/examples/is-penpot-studio/llms.txt)
   or the user's named checkout. Require remote MCP on updates too, even
   with an existing kit. For an explanation only, describe the changes without
   running setup. Show the installed menu even if remote verification is pending.
   Never select another item automatically.
7. **Check connection.** Use the read-only remote check below. If the kit or
   remote configuration is missing, suggest 6. Skip setup, credential changes,
   design generation and writes.

## Remote Penpot MCP only

For all live work, confirm the remote connector for the intended site using
its details, its HTTPS `/mcp/stream` endpoint or a session ID matched to the
tab's built-in **MCP → Copy session ID**. A local CLI entry can coexist with
a remote connector. Never use or troubleshoot local MCP as a Studio fallback.
If the route is uncertain, leave live work pending and ask for the remote
connector details or the session ID from the tab.

For any **live Penpot work**, use the installed official Penpot AI Kit at
`~/.penpot-ai-kit` or its configured `PENPOT_KIT_HOME`. Read its `AGENTS.md`
and `skills/penpot-router/SKILL.md`. Respect a route already selected by the
host. Follow the kit's preflight, applicable workflow and review checkpoints.
Call `high_level_overview` once before Penpot actions in a session.

### Read-only remote check

- Ask the user to choose **MCP → Connect** in the target tab if needed.
  With several sessions, ask which to use unless the user specified one.
  Pass the chosen `sessionId` when supported. If the client cannot target it,
  ask the user to leave only the intended tab connected. Never guess an ID.
- Read `penpot.currentFile?.name` and `penpot.currentPage?.name` via `execute_code`.
  A connected dashboard may have neither. Report the connected session and
  ask the user to open the design file in that same tab, then retry.
- With a page open, read `penpotUtils.shapeStructure(penpot.currentPage.root, 1)`.
  Confirm the intended file and page are readable before reporting success.
  Report a session ID only when confirmed. If the tool omits it, say so.

Match the target before any edit. If the kit or remote connection is unavailable,
offer the applicable offline critique, brief or handoff and state what remains
unverified. Never imply you changed a file you could not access.
