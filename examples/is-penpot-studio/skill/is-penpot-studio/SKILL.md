---
name: is-penpot-studio
description: Use Penpot Studio to browse connected files, design an app or feature, compare or refine designs, implement or review a board, and capture or refresh a running iOS, Android or fixture-driven web app in Penpot. Also handles practice, setup, updates and connection checks.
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
7. View Penpot connections
8. Capture an iOS app in Penpot
9. Capture an Android app in Penpot
10. Learn the Studio workflow with Field Notes
11. Design an app or feature
12. Capture fixture-driven web app states in Penpot

Reply with a number or describe your task. Try 1 or 10 without a Penpot connection.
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
7. 查看 Penpot 连接
8. 将 iOS 应用界面快照导入 Penpot
9. 将 Android 应用界面快照导入 Penpot
10. 用 Field Notes 学习快照与设计提案
11. 设计应用或功能
12. 将测试数据驱动的网页应用状态导入 Penpot

回复编号或直接说你的需求。还没连接 Penpot 也可以先试 1 或 10。
```

## Routes

Go straight to the requested task, including “list my projects”, “open
Library in Recorder” or “compare these two open files”. Comparing existing
files is read-only by default. No menu selection is required.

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
7. **View connections.** Run [read-only discovery](references/connections.md)
   and show what each tab can access. Stop after the summary. Skip navigation,
   setup, credential changes and writes. Suggest 6 only for a missing kit or
   remote configuration.
8. **Capture iOS.** Follow [iOS app snapshots](references/ios-snapshot.md) to
   capture selected runtime states. Refresh `iOS · Latest main` in place from
   the verified current `origin/main` build. Add its stable link to the file
   index when first publishing it or when asked to update the index. This
   route owns writes to app snapshot pages. Direct capture requests use it too.
9. **Capture Android.** Follow [Android app snapshots](references/android-snapshot.md)
   to capture selected runtime states. Refresh `Android · Latest main` in place
   from the verified current `origin/main` build. Add its stable link to the
   file index when first publishing it or when asked to update the index.
   Direct Android capture requests use this route.
10. **Field Notes guide.** Read and show the [worked example](references/field-notes.md).
   Explain how the same app file supports a runtime refresh and a design
   proposal. Show the two example requests and their destinations. This is an
   offline guide and makes no changes.
11. **Design an app or feature.** Follow the [app design workflow](references/app-design.md)
    for a new design from a brief or the first editable design from an app's
    code, Storybook or approved screenshots. Direct design requests use this
    route. Start with the user's journey and platform, resolve an editable
    destination and use the official kit to build and review the work.
    Return the design and handoff. Use 4 when asked to implement in code.

12. **Capture web.** Follow [fixture-driven web snapshots](references/web-snapshot.md).
    Drive the running app with a reproducible fixture and verify a visible landmark
    before capturing each state. For audits and moving UI, [classify coverage and
    storyboard timed frames](references/web-snapshot.md#coverage-and-motion), with
    a separate reduced-motion case. Publish or refresh **Web · Latest main** by
    stable state ID. For editable proposals instead of screenshot evidence, use 11.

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

### Read-only discovery and targeting

For setup verification, option 7 and live tasks, follow
[Connected tabs](references/connections.md). A team dashboard, project
and open design are all valid connections. Match the request by name or
link. Ask only if the target is ambiguous. Keep session IDs internal.
Before editing, recheck the exact file, page and board in the chosen tab.

For a capture or design task scoped to an open file, start with its
[file index](references/canvas.md#use-the-file-index). Runtime snapshots are
read-only evidence for design tasks. For a proposal, check the
[matching feature page](references/canvas.md#propose-from-a-runtime-snapshot)
in the same file before adding a board. With no editable feature page, use
the [app design workflow](references/app-design.md#resolve-the-design-destination).

Before presenting a proposal that adds or changes a control, complete the
[control review](references/canvas.md#review-interactive-controls). Use the
same check for read-only reviews of changed controls. Include the evidence
in the existing review checkpoint.

If the kit or remote connection is unavailable,
offer the applicable offline critique, brief or handoff and state what remains
unverified. Never imply you changed a file you could not access.
