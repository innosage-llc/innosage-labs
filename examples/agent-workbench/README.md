# Agent Workbench

Open a second view of **one native Codex CLI thread**. Send a message in either window, then highlight part of a reply in the browser and choose **Make checklist**. The terminal shows the same prompt and result.

## Try it

Use a trusted local checkout of Labs on macOS with Node.js 22+, npm, an interactive terminal, a default browser for HTML files and a signed-in [Codex CLI](https://learn.chatgpt.com/docs/cli/reference). Tested with Codex 0.177.4. Check `codex login status` first. In the Labs root, prepare the example once.

```sh
cd examples/agent-workbench
npm ci --ignore-scripts
```

Start a workbench-capable native session with one command.

```sh
npm start
```

1. In that terminal tell Codex to remember a random word and reply “saved”.
2. Type `$agent-workbench`, select the skill and submit. Review any command permission prompt in Codex. The skill runs `node open.mjs` and returns after the browser connects. Wait for its reply and **Connected**.
3. In the browser ask for the word and supply a different word to remember. Check that both the prompt and the answer appear in the terminal.
4. Ask the terminal for the browser word and a packing suggestion. Both appear in the browser. Highlight part of the suggestion and choose **Make checklist**. Check for one new request and matching checklist in both windows.
5. Reload the browser to reconnect. Quit this Codex terminal with `/quit` to stop the server and revoke access.

**中文验证**

启动后先在终端让 Codex 记住一个随机词，再输入 `$agent-workbench`，选中并发送。如有提示，确认本次运行 `node open.mjs`。等网页显示 Connected 后，在网页问第一个词并给出第二个词。回终端问第二个词并请它给出出行建议。选中网页回复中的一句，点 **Make checklist**，两边应只新增一轮。

## Scope and recovery

- Start with `npm start` **before** the conversation. This launches the real TUI with `codex --remote` on a dedicated [Codex App Server](https://learn.chatgpt.com/docs/app-server) over a private Unix socket. An arbitrary existing standalone CLI cannot be attached later. The workbench binds the first original thread observed on this server and checks the invoking command's thread ID. Stay in that thread. Switching threads, forks, other providers and resuming after quitting are outside this example.
- The launcher needs a visible [repository skill](https://learn.chatgpt.com/docs/build-skills), Unix socket access and permission to open a local HTML file. If the skill is unavailable, check the working directory, repository trust and CLI version. If pairing times out, fix browser or sandbox access and invoke the skill again in the same terminal. A new pairing replaces the previous tab's access.
- Small text conversations only. The browser requests an authoritative `thread/read` snapshot roughly every 600 ms while active. It shows submitted user text and final agent text. Tool output, private reasoning, intermediate commentary, attachments and token-by-token rendering are excluded. The terminal remains the place for tool prompts, approvals and interruption.
- Messages and selections go to the same Codex account, model and permissions as terminal work, with the same inference costs and possible tool effects. Use only trusted content and keep secrets out of prompts and replies. Anyone who can use the paired tab can act in this thread. This is a single-user local example.
- Send from one surface at a time. The bridge rejects busy or duplicate browser submissions and never automatically retries an uncertain send. Codex can combine a simultaneous terminal submission with an active turn. If delivery is unclear, check the terminal first. A lost app-server connection fails closed. Browser reconnect only works while the original supervisor and server are alive.

## Offline checks

With the dependencies above, local Google Chrome, Python 3.10+ and the Labs checkout, run this command from the example. No account, API key, Codex process or model request is needed.

```sh
npm test
```

The [registry](promises/registry.json) maps each ID to a test using the [synthetic thread](fixtures/thread.json). The [Labs promise runner](../is-photo-curator-v2.1/scripts/run_promise_health.py) reports each result. Missing, skipped or misbound checks fail the command. The [local CI dispatcher](../../scripts/recorder-gate/local-ci.mjs) runs a locked offline install and this suite on changes to the example. Prime the local npm cache with the one-time install first.

| Promise | Behavioral check |
| --- | --- |
| AW-01 | Exercise the startup command with stand-ins, connect a browser through the real helper process and HTML redirect, reject wrong threads, forged origins, hosts, missing auth and reused pairing codes. |
| AW-02 | Read terminal messages, ignore private and foreign events, recover from disconnection and reload without duplicates. |
| AW-03 | Submit through the bound server, reject competing operations and keep an unobserved receipt pending. |
| AW-04 | Exchange both markers after the helper exits, compare both views and fail closed on mismatched, inaccessible or lost sessions. |
| AW-05 | Validate the selected substring, double-click the action and check for one turn and its exact reply. |

The tests exercise the real browser UI, HTTP server and provider adapter against a synthetic WebSocket peer standing in for Codex and the terminal. Run **Try it** separately to verify a live model and native TUI with a new CLI release.

## Adapter boundary

`start.mjs` owns the foreground CLI and app-server lifetime. `codex.mjs` observes the original thread, reads public text and issues only scoped `turn/start` requests. `workbench.mjs` accepts a session with a name, identity check, read and send operations. It serves the provider-independent browser on a random IPv4 loopback port with exact Host and Origin checks. A short-lived single-use fragment pairs the tab. Subsequent API calls require a bearer token held in session storage. A send receipt alone adds no message. The next snapshot must contain the turn. There is no session picker or transcript import.
