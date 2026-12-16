# Connected tabs

Use this for option 7, setup verification and direct requests. A remote
[Penpot session](https://help.penpot.app/mcp/#working-with-multiple-files)
follows one browser tab. The tab can change files or return to the dashboard
with the same session ID. Browser focus gives no indication of the target.

## Discover

1. Follow the remote-only and AI Kit preflight in [SKILL.md](../SKILL.md).
   For a dashboard, skip the kit's file-only reads until a file is ready.
2. Send the contents of [inspect-tab.js](../scripts/inspect-tab.js) as
   `execute_code`'s `code`. This runs inside Penpot. If the person specified
   a session, pass its `sessionId` alongside `code`. Otherwise omit it.
3. A single tab answers directly. With several tabs the server can return a
   selection message listing sessions. Use **each returned ID** for a separate
   read-only probe, even when several rows say “no active workspace”.
   Keep the ID with its result. Never guess IDs or infer a tab from list order.
4. If no tabs are connected, suggest **MCP → Connect** in a dashboard or file.
   Keep healthy results when another tab fails. Retry a loading tab once.
   If suspended, suggest focusing that tab. If disconnected, suggest
   **MCP → Connect** there. A missing tab or a failed probe never justifies
   silently switching destinations.

Check the connector's tool schema for `sessionId`. If the current wrapper
omits it, use an already configured, verified remote connection for the same
site that supports targeting. With a registered remote server in Codex CLI,
use [codex app-server](https://developers.openai.com/codex/app-server/) over
stdio if needed. Exclude local Penpot entries from that process. Initialize,
start an ephemeral thread and check `mcpServerStatus/list` with `threadId`
and `serverName`. Use `mcpServer/tool/call` with `threadId`, the verified
`server`, `tool` and `arguments`. Keep credentials and raw config private.

If targeting is unavailable, report the limitation. Only for a task that
needs a particular tab, ask the person to leave just that tab connected.
Never disconnect tabs yourself.

## Show connections

For option 7, give the count and one short line per tab in the user's
language. End there. During setup, follow the summary with the menu.
For a direct task, skip the summary and act on the match.

> **Penpot · 已连接 3 个标签页**
>
> - **Studio** · 团队首页，可以浏览项目
> - **Recorder** · 项目，13 个文件
> - **Library** · 设计文件，当前页面「Saved」，可以查看图层

Use actual names and counts, including zero. A team can list projects.
A project can list files. An open file passes the page check when its
structure is readable, including an empty page. A read cannot prove edit
rights. When `readable` is false or the screen is unknown, show only the
confirmed context and what is pending. Keep IDs, addresses and unrelated
project or file names out of the summary.

## Match the request

Use the unique match directly. Keep the verified site, session (when
available) and resource IDs together for this task. Pass `sessionId` on
each targeted read, export or change. If the only session has no exposed
ID, omit it. Recheck identities after a tab changes or reconnects.

- **Browse.** For “my projects” prefer the team dashboard. For “files in
  Recorder” prefer that project. Use `penpotMgmt.listProjects({ teamId })`
  and the matching project's `listFiles()` without navigating. Equivalent
  views of the same verified team or project need only one read. Being able
  to list a project does not mean it is open in that tab.
- **Open.** Prefer an already open match. When asked to open a file, resolve
  its ID within the named project and use `penpotMgmt.openFile(fileId, { teamId })`
  in the matching tab. Reacquire the file, page and shapes after navigation.
  If opening a file would interrupt other work, ask first.
- **Compare.** Resolve each named source separately. Check the file and page
  IDs again when reading each source, even if the names still match. Label
  results by file and page. A changed or unavailable source stays pending.
  Creating or changing a board needs a separate, unambiguous destination.
- **Choose.** Respect explicit links, names and session choices. For a follow-up
  use the confirmed choice within this task. If several targets still fit,
  ask one short question with named choices, e.g. “Which page, A. Recording
  / Active or B. Library / Saved?” Resume the original request on A or B.
  Reserve **MCP → Copy session ID** for indistinguishable tabs or troubleshooting.
- **Edit.** In the same `execute_code` call as each change, check the current
  file and page IDs against the chosen ones and resolve the intended board
  in that page before writing. Stop on mismatch, rediscover and clarify any
  changed destination. For a design write, use the
  [design page guard](canvas.md#propose-from-a-runtime-snapshot). Keep the
  kit's approval checkpoints.
