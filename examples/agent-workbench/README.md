# Agent Workbench

Send one installation prompt to Codex, then open the same native CLI chat in a browser with `$agent-workbench`. Send from either window or select part of a reply and choose **Make checklist**.

## Install once · 一条消息安装

Paste **one** of these prompts into the signed-in local [Codex CLI](https://learn.chatgpt.com/docs/developer-commands?surface=cli). Review any one-time download or write approval. No checkout, package manager or setup script is needed.

~~~text
请用 Codex 内置的 $skill-installer 从 https://github.com/innosage-llc/innosage-labs/tree/main/examples/agent-workbench/.agents/skills/agent-workbench 安装 agent-workbench 到当前 $CODEX_HOME/skills（未设置时用默认目录）。若已有同名技能，请停止并告知我，不要覆盖。核对 SKILL.md、scripts 和 web 是否齐全，安装后告诉我如何使用，先不要启动。
~~~

~~~text
Use the built-in $skill-installer to install agent-workbench from https://github.com/innosage-llc/innosage-labs/tree/main/examples/agent-workbench/.agents/skills/agent-workbench in this Codex user's skills directory. Stop and tell me if it already exists. Verify SKILL.md, scripts and web, then tell me how to use it without launching yet.
~~~

The built-in [skill installer](https://learn.chatgpt.com/docs/build-skills) copies [this entire folder](.agents/skills/agent-workbench) to its user skill location (normally `$CODEX_HOME/skills/agent-workbench`, default `~/.codex/skills/agent-workbench`). It refuses an existing destination. Use the next turn. If the skill picker has not refreshed, restart Codex and resume the intended chat.

**Requirements.** A local Mac, a browser that opens HTML files, Node.js 22+, and the native Codex CLI with its shared local daemon. Tested with Codex 0.177.4. Installation needs GitHub access and Python 3 for the installer. Use a trusted working folder and allow the specific local launcher to access the Unix socket, bind loopback and open the browser. A restricted host can block this. Linux desktop launch is experimental. Windows and other agents are unverified.

## Open from any working directory · 在任意工作目录使用

1. In an ordinary primary CLI chat, ask Codex to remember a random word and reply “saved”.
2. Type `$agent-workbench`, select the skill and send. Review any command approval. Wait for the reply and **Connected** in the browser. Check the thread suffix against the CLI receipt.
3. Ask the browser for the first word and give it another random word to remember. Check the terminal for both the question and reply. Ask the terminal for the second word and a packing suggestion.
4. Highlight part of the suggestion in the browser and choose **Make checklist**. Both windows should show one request and the same checklist. Reload the page to reconnect without submitting again.

在任意可信目录的原生 Codex CLI 中，让它先记住一个随机词。下一轮输入 `$agent-workbench`，选中技能并发送，按需确认本次运行。若技能尚未出现，重启 Codex 后恢复原对话。等网页显示 **Connected**，核对会话编号末八位。在网页问第一个词并给出第二个词，回终端问第二个词。选中网页回复中的一句，点 **Make checklist**，两边只应新增一轮。需要 macOS、已登录的 Codex CLI 和 Node.js 22+。

## Reconnect, stop or update

- Send `$agent-workbench` again in the same chat to open another tab and revoke the old one. Send `$agent-workbench stop` to shut down the shared-chat bridge immediately. Closing the tab leaves a five-minute reconnect window. The bridge also stops on daemon loss or thread unload. **Quit alone can leave a loaded chat accessible** during Codex's [inactivity grace period](https://learn.chatgpt.com/docs/app-server). Stop the bridge first. Stay in the paired chat. Changing chats never redirects the tab.
- If the daemon cannot expose this thread (including `--no-daemon`), check `/daemon`, the CLI version and permissions. The skill can offer to open a **new, empty** native CLI and browser together after you explicitly agree. Review any trust prompt in that terminal. Only the new pair shares messages. Quit that terminal with `/quit` to stop it. No conversation is copied. 如果当前会话无法接入，只有在你明确同意后才会打开新终端和网页。新会话不继承原聊天记录。
- If the browser fails to connect, check the default HTML opener, retry in the same terminal and wait for confirmation. A missing file means the skill is incomplete. Ask Codex to verify the installed package with its bundled `scripts/open.mjs --check` using Node. This checks files only.
- To remove or update, stop the workbench first. Ask Codex to show the exact installed directory and check for local changes. After confirming, move just that directory to a backup outside all skill paths. For an update use the installation prompt again and verify before discarding the backup. For removal leave it outside the skill paths. Restart Codex if necessary. No global configuration to undo.

## Scope

The tab can act in this one conversation with your account, model, permissions and inference costs. Keep it private and use trusted prompts. Approve, decline or interrupt in the CLI. This example is for small text chats. It reads submitted messages and final text roughly every 600 ms, omitting tool output, private reasoning, intermediate commentary and attachments. Send from one window at a time. The bridge rejects busy or duplicate submissions and never retries an uncertain send. Check the terminal before resending. Forks, subagents, switching threads and reattaching after a daemon restart are outside this example.

## Developer checks

The installed skill uses only Node built-ins and the local Codex CLI. From a trusted checkout of this example, `npm start` still starts the original dedicated CLI. Invoke the skill there to pair the browser. For **offline regression tests** use Python 3.10+, Chrome and the locked test-only dependencies.

~~~sh
npm ci --ignore-scripts
npm test
~~~

The [registry](promises/registry.json) maps IDs to executable tests using a [synthetic thread](fixtures/thread.json). The [Labs promise runner](../is-photo-curator-v2.1/scripts/run_promise_health.py) reports each result. Missing, skipped or misbound checks fail the command. The [local CI dispatcher](../../scripts/recorder-gate/local-ci.mjs) runs an offline install and this suite on changes to the example. Prime the npm cache first.

| Promise | Behavioral check |
| --- | --- |
| AW-01 | Exercise the original launcher, real helper, HTML redirect and browser. Reject wrong threads, forged origins, hosts, missing auth and reused codes. |
| AW-02 | Read terminal messages, ignore private and foreign events and recover on reload without duplicates. |
| AW-03 | Send through the bound server, reject competing operations and keep an unobserved receipt pending. |
| AW-04 | Exchange both markers after the helper exits. Reject mismatched, inaccessible or lost sessions. |
| AW-05 | Double-click the selection action and check one turn with its exact reply. |
| AW-06 | Copy only the installable directory. Check completeness, missing files, missing prerequisites and repeated installation. |
| AW-07 | Launch the installed copy from an unrelated folder with a synthetic daemon, pair twice, send, reload and revoke. |
| AW-08 | Require a deliberate new-chat choice, open the dedicated pair and handle a failed desktop launcher. |

The tests use real Chrome, the local HTTP server and provider adapter with stand-ins for Codex and desktop openers. Verify the exact GitHub prompt, native CLI and model separately using the steps above in a disposable home.

## Adapter boundary

The [skill](.agents/skills/agent-workbench/SKILL.md) runs its own short-lived launcher. The shared bridge uses the local socket reported by `codex app-server daemon version` and the invoking primary thread ID. The dedicated supervisor observes the native TUI's original thread on its own private server. Both use [App Server](https://learn.chatgpt.com/docs/app-server) reads and scoped `turn/start` calls. No listing, resume, transcript import or terminal automation. The provider-independent browser uses a random IPv4 loopback port, exact Host and Origin checks, a short-lived single-use fragment and a bearer token in session storage. A send receipt alone adds no message. The next snapshot must contain the turn.
