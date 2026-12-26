# Token usage in a folder review

Expand **本轮核验摘要** below the folder name. The same card appears in **帮助 → AI 是如何给出这些建议的？**. Choose **English** in Help to translate both cards. Reopening a folder reads the saved review. Changing your sign-in never relabels that review.

## Try both methods offline

Use macOS with the normal v2.1 [local tools](../tests/README.md). Run one command at a time from `examples/is-photo-curator-v2.1`. Press Enter in the terminal after inspecting the card to remove the disposable workspace.

```sh
python3 -B tests/usage_demo.py chatgpt
python3 -B tests/usage_demo.py api_key
```

Both copies of the skill review one generated portrait through Menu 1 and serve the actual workbench. ChatGPT replays synthetic Codex messages. API key runs the direct Responses client against a loopback HTTP fixture with a dummy key. Both say **Simulation** and show 10,500 raw tokens and 4,900 weighted units. Only API key shows a simulated estimate of $0.00053 USD. These commands need no account or network service. The normal Hero preview separately reports **Simulation · No AI calls**.

With the native Codex CLI installed on macOS, try `python3 -B tests/usage_demo.py api_key --loopback`. It uses the real client with disposable dummy auth, a local streaming Responses fixture and a sandbox allowing only that local port. Test code accepts only that exact mock endpoint. The fixture returns an unknown model and a nonstandard tier. Codex reports 4,864 raw tokens but cannot attest the upstream model and tier, so there is no price. No request goes to the paid API. Add `--check --browser` to any demo to assert both views through reloads with Playwright and exit.

### What the two cards look like

The [ChatGPT screenshot](evidence/usage/chatgpt-measured.png) shows a completed, measured two-turn run on generated media with 22,855 tokens. It predates the removal of the requested model label from Codex results. Compare [a direct API estimate](evidence/usage/api-estimate.png) with [an unavailable price through Codex](evidence/usage/api-loopback.png). Both API examples use simulated data. These examples exercise different inputs and cannot be used to rank methods.

## Measure a real Menu 1 batch

For a [measured review](../skill/is-photo-curator/references/curation-guide.md#measured-codex-review), use `--codex` with an existing ChatGPT sign-in, or authorize a single API batch using one of the two paths below.

| Reviewer flags | Credential used | Price coverage |
| --- | --- | --- |
| `--codex --allow-api-cost` | Existing Codex API-key sign-in | Token counts only. The app-server can omit upstream tariff metadata. |
| `--openai-api --allow-api-cost` | Explicit direct request using an already configured `OPENAI_API_KEY` | Standard estimate when the response confirms a supported model and tier. |

The direct client sends a single [authenticated request](https://developers.openai.com/api/reference/overview/) to OpenAI Responses with storage off. It accepts no redirects or custom endpoints and performs no retries. It binds the response ID, [usage, actual model and service tier](https://developers.openai.com/api/reference/python/resources/responses/methods/create) to that request. A key found in the environment alone never establishes usage. Never paste a key into a chat, browser or command line.

Measured photo, event and Live Photo reviews use freshly rendered numbered sheets. The launcher verifies current source files and generated previews under the workspace lock and strips JPEG metadata. Removed, substituted or older unverified previews require a local review before a request can proceed. After an interrupted group check, use `curation-step --run "<RUN>" --begin` to recover the outstanding page. Each new paid batch requires separate consent.

Ordinary external assistants retain their normal submission workflow. If an assistant supplies decisions without trustworthy per-turn usage, the card says **Usage unavailable** or **Partial records**. The app never submits the same images again to measure them.

For Codex, the launcher starts an ephemeral [Codex app-server](https://learn.chatgpt.com/docs/app-server) thread for each requested analysis. It checks the effective built-in OpenAI provider, returned model and `account/read` before the turn and checks the account again after it. Sign-in updates during a turn can make the method unclear. A switch **between** attributable turns gives **Mixed methods**. Custom gateways are unsupported. [Provider credentials can override a login](https://learn.chatgpt.com/docs/auth), and [non-interactive environment overrides](https://learn.chatgpt.com/docs/non-interactive-mode) depend on the client. The launcher strips key and endpoint overrides. It never reads global session totals or attaches to another chat.

For Codex, only `thread/tokenUsage/updated` for the returned thread and turn count. A fresh thread has one turn. Its cumulative total already includes the last update. Duplicate notifications and accepted batch replays add nothing. Separate attempts, including rejected judgments, consume work. Interrupted requests, inconsistent counters or unmeasured batches suppress comparisons and estimates. A legacy or stale receipt cannot imply zero usage. Counts cover reviewer turns only, excluding the coordinating chat, local preparation and unrelated work.

The runtime saves a run and inventory binding, eligible counts, method, supported model, coverage flags, token counters and hashed turn identifiers with the local checkpoint. The browser receives a summary. No provider credentials, account details, prompts, raw events or thread identifiers are added to usage records. Normal review decisions and user edits stay in their usual files.

## Read the numbers

* **Raw tokens** = input + output. Cached input is included in input. [Reasoning tokens](https://developers.openai.com/api/docs/guides/reasoning/) are included in output.
* **Reference index** uses [pc-work-v1](../benchmarks/README.md). Weighted units = uncached input + 0.05 × cached input + 5 × output. Compare similar work per 100 newly eligible photos or per minute of eligible source video. Each target counts once. Mixed media, zero denominators and unavailable duration use the whole-run total. ChatGPT shows no subscription percentage or dollar charge.
* **API key** adds an estimated USD amount for supported, complete runs. [OpenAI standard pricing](https://developers.openai.com/api/docs/pricing/) checked 2026-12-26 for `gpt-6-luna` is $0.10 per million uncached input, $0.01 per million cached input and $0.50 per million output tokens. Sum those components across turns. Unknown models, reroutes, cache writes and totals over 272,000 input tokens per turn have no estimate. Account discounts, taxes and other services are outside this estimate. Check actual charges with your provider.

The index is advisory. Neither the score nor any increase changes review eligibility, judgments, verification gates or CI. The separate benchmark keeps its existing ChatGPT-only live opt-in.

## 在工作台查看本轮用量

展开文件夹名称下方的 **本轮核验摘要**，或打开 **帮助 → AI 是如何给出这些建议的？**。用量跟随本轮记录，切换登录方式不会更改历史结果。支持实测的 Codex 复核会自动识别 ChatGPT 或 API 密钥。外部助手未提供可归属到本轮的用量时，会提示不可用或仅有部分记录。不同批次可显示多种调用方式，同一批次身份冲突会提示无法确认。

照片、事件和实况照片复核会核对原文件和预览，只发送去除元数据的编号图。原文件或预览已变化、旧预览无法验证时，请在本机检查。相似组复核中断后，先恢复进度，再单独确认下一批费用。

输入已包含缓存，输出已包含推理。参考指数按每 100 张符合条件的照片或每分钟原视频比较，混合素材或分母缺失时显示整轮加权总量。ChatGPT 不显示费用或额度百分比。只有完整、费率明确的直接 API 记录才显示美元估算。Codex 的 API 密钥登录可显示用量，但无法确认费率，因此不显示价格。使用已配置的直接 API 复核时，须为本批次明确授权费用，切勿把密钥粘贴到聊天或命令行。上面的两条离线命令均使用生成素材和模拟数据，不读取现有登录信息，也不会产生 API 费用。
