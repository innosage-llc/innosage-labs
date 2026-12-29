# Token usage in a folder review

After Menu 1 finishes, the summary below the folder name shows efficiency or explains why it’s unavailable. Choose **English** in Help to translate the summary. **Review details** shows coverage and the link to AI reasoning. Open **Token details** for counts and **Scope and calculation** for how they were measured. If there’s no reliable count or estimate, open **Why unavailable?** for the evidence requirements. No prompt, switch or setup is needed. A pause keeps the same receipt. A confirmed **Reset & Analyze from Scratch** starts a new one, including through the Orca handoff. Reopening reads local results only.

## What the summary means

Each new review tags a submission with the stage and elapsed time **before** the next batch opens. The workbench and Help read one local receipt. No comparison history is kept. These numbers never set a price, choose a model or change a selection.

- **Tokens/photo** counts photo, Live Photo audio and group checks per eligible photo. **Tokens/source min** counts video judgments, frame checks, selections and overviews per minute of eligible footage. The source duration and sampled frames count each eligible video once. Event planning and work without a single attributable stage stay separate, even in a mixed review.
- **Uncached input** subtracts cached tokens from input on records that report both. The percentage divides their summed cached input by their summed input. For example, 100 cached out of 100 and zero out of 900 yield 10%. A third submission without a cache number makes coverage 2/3. A missing or zero denominator gives an unknown rate. Partial rates use only the reported portion over the original eligible scope. They never extrapolate.
- **Review seconds/source min** uses the timing report's video review phases, excluding preparation, waits and the duplicate per-item projection. **Tokens/frame** divides video work by sampled frames only with full frame-count coverage. These are sampled source frames, not an assertion that a model saw every frame.
- **Resubmissions** count repeated attempts on the same begun evidence. A response used by several submissions counts once. A stage or clip needs agreement across those submissions. Conflicting counters remain unknown. The repeated row includes only responses used entirely for resubmissions and is already included in the totals. It shows input in those requests, not how much text was identical. Repetition says nothing about cache hits. The elapsed-time rows group observations within this run, including separate local estimates. Input size includes request context. Only explicit host measurements establish context occupancy.
- **Older results** keep saved totals and available timing. Untagged work cannot be split by media, retry or time. Open a new review on disposable copies to verify those details. Reopening an old folder does not backfill counters or call a model.
- **Private diagnostics** include `review-usage.json` and matching ordinal subsets in `video-performance.jsonl`. They share the workbench's measured and estimated breakdowns and use null or unknown for missing counts. A rotated timing trace can lack some clips. Never sum those subsets into the run total again.

## Does token counting require Codex?

The automatic reader needs a matching Codex decision response. A host with its own request counters can use the [bound host adapter](../skill/is-photo-curator/references/curation-guide.md#optional-video-performance-diagnostics). Codex can use ChatGPT sign-in or an API key. Neither credential alone establishes usage. A direct OpenAI Responses review can use the usage returned by the API without Codex. Local workload estimates also work without Codex.

**Usage unavailable** means the counts couldn’t be verified and too little saved material could be matched to this review to estimate its workload. The review can still pass verification. A missing price or unknown payment method alone never hides measured counts.

## What gets counted automatically

* **Measured** covers the reviewer responses that issued judgments. The ordinary installed launcher recognizes current Codex session metadata when available (tested with native Codex 0.177.4). It matches the active review owner, run, begun batch, request time, thread, session and exact tool call. A local observer waits up to five seconds for command completion and checks the adjacent per-response usage record in the tail of that exact session file. The observer waits for any active checkpoint writer and rechecks the run before saving. Late settlement leaves an already confirmed fresh review valid. The workbench refreshes pending counts for up to a minute. Thread totals, machine login, keys in the environment and unrelated chats are never sources. Only numeric workload and timing data, coverage flags and hashed identifiers go into the host usage receipt. The response includes its input context and may include other work in that same response. Earlier preparation, exploratory chat and later messages are outside this scope. Ordinary Codex records do not attest payment method, model rates or allowance.
* **Estimated** uses the local workload below when a host supplies no attributable counts, including unsupported session formats, missing metadata, inaccessible or ephemeral logs and unsupported commands. The launcher never resends evidence, requests a second opinion, changes sign-in or authorizes a charge for accounting.
* **Partial records** keeps the measured portion visible alongside a separate estimate where possible. A rejected review effort can count even though the batch still needs correction. Replaying an accepted receipt adds nothing. Missing fields keep their own coverage. Do not add a saved-evidence estimate to measured tokens.
* **Simulation** identifies fixture data. **No AI calls** requires a local-only receipt. A missing or stale receipt, or too little evidence to reconstruct, can still give **Usage unavailable**.

## Local workload estimate

`pc-payload-v1` estimates the review material made available to the reviewer, not a provider invoice. A batch stores only numeric summaries of the begun evidence and the submitted judgment, including retries. An authorized provider request with missing counters uses its text, schema, images and returned decision when available. Only the material provided can count. The model might examine just part of a packet.

1. Serialize retained structured fields as compact sorted Unicode JSON, omitting protocol identifiers and image path fields. Count each run of up to six ASCII letters, three digits or three ASCII punctuation marks as one piece. Count each other non-space character as one. Include visible cue text only when supplied. Audio waveforms, hidden context, tool overhead, caching and internal reasoning cannot be reconstructed.
2. Use the dimensions of supplied generated images. Scale the longest side down to at most 2,048 pixels. Multiply the two dimensions rounded up in 32-pixel patches, capped at 2,500 per image. A 1,440 × 1,200 sheet gives 45 × 38 = 1,710. The [vision guide](https://developers.openai.com/api/docs/guides/images-vision/) describes patch-based inputs for some models. This reference geometry and cap are fixed for comparability. Model-specific scaling, detail and multipliers can differ substantially.
3. Estimated raw equivalents = input pieces + patches + output pieces. Use the same uncached and output weights as pc-work-v1 and report at most two significant digits. Missing images or outputs mark partial coverage. Use the original eligible scope for normalization, never the number of recommendations kept.
4. For an older verified run, require matching run and inventory evidence. Reconstruct a sample from retained recommendations, reasons, authorized sound advice, video reviews and event scenes. Include the standard 16-slot numbered photo grids only when the recorded scope matches the reviewed photos. When incremental attribution is uncertain show the sample total. This read-only estimate may include reused decisions. Original prompts, retries and some images are missing. The generated PC-15 example has seven sheets, about 15,000 raw equivalents and 25,000 weighted units for the mixed run. These numbers apply only to that fixture.

### Calibration

Offline checks used `tiktoken 0.14.0` with `o200k_base` on five small examples, without a runtime dependency. They check scale on visible text only. They do not establish accuracy for a whole conversation or vision model.

| Example | Reference pieces | pc-payload-v1 |
| --- | ---: | ---: |
| Clear smile in the park. | 6 | 6 |
| 保留笑容自然、光线柔和的照片。 | 13 | 15 |
| One numbered decision in JSON | 23 | 23 |
| One Chinese sound decision in JSON | 35 | 36 |
| Event and scene in JSON | 40 | 42 |


## Try both methods offline

Use macOS with the normal v2.1 [local tools](../tests/README.md). Run one command at a time from `examples/is-photo-curator-v2.1`. Press Enter in the terminal after inspecting the card to remove the disposable workspace.

```sh
python3 -B tests/usage_demo.py chatgpt
python3 -B tests/usage_demo.py api_key
```

Both copies of the skill review one generated portrait through Menu 1 and serve the actual workbench. ChatGPT replays synthetic Codex messages. API key runs the direct Responses client against a loopback HTTP fixture with a dummy key. Both say **Simulation** and show 10,500 raw tokens and 4,900 weighted units. Neither produces a monetary estimate. These commands need no account or network service. The normal Hero preview separately reports **Simulation · No AI calls**.

With the native Codex CLI installed on macOS, try `python3 -B tests/usage_demo.py api_key --loopback`. It uses the real client with disposable dummy auth, a local streaming Responses fixture and a sandbox allowing only that local port. Test code accepts only that exact mock endpoint. The fixture returns an unknown model and a nonstandard tier. Codex reports 4,864 raw tokens but cannot attest the upstream model and tier, so there is no price. No request goes to the paid API. Add `--check --browser` to any demo to assert both views through reloads with Playwright and exit.

Run `python3 -B -m unittest discover -s tests -p test_run_efficiency.py -v` and `node tests/test_v2_ui_promises.cjs --capture-evidence /path/to/empty-output` for generated mixed, partial and unsupported-host examples. The 207-submission workload has a 79-second review per minute of source footage. Its local estimate is about 1.5 million visible tokens. The measured example verifies 50% cache share. The partial example has 99 matched cache records.

## When a separate provider reviewer is already authorized

The [provider reviewer](../skill/is-photo-curator/references/curation-guide.md#measured-codex-review) replaces the ordinary judgment for that batch. Use `--codex` with an existing ChatGPT sign-in, or authorize a single API batch using one of the two paths below.

| Reviewer flags | Credential used | Usage coverage |
| --- | --- | --- |
| `--codex --allow-api-cost` | Existing Codex API-key sign-in | Token counts only. The app-server can omit upstream tariff metadata. |
| `--openai-api --allow-api-cost` | Explicit direct request using an already configured `OPENAI_API_KEY` | Counts supplied by the bound response. |

The direct client sends a single [authenticated request](https://developers.openai.com/api/reference/overview/) to OpenAI Responses with storage off. It accepts no redirects or custom endpoints and performs no retries. It binds the response ID, [usage, actual model and service tier](https://developers.openai.com/api/reference/python/resources/responses/methods/create) to that request. A key found in the environment alone never establishes usage. Never paste a key into a chat, browser or command line.

Provider photo, event and Live Photo reviews use freshly rendered numbered sheets. The launcher verifies current source files and generated previews under the workspace lock and strips JPEG metadata. Removed, substituted or older unverified previews require a local review before a request can proceed. After an interrupted group check, use `curation-step --run "<RUN>" --begin` to recover the outstanding page. Each new paid batch requires separate consent.

With the provider reviewer’s `--codex` option, the launcher starts an ephemeral [Codex app-server](https://learn.chatgpt.com/docs/app-server) thread for each requested analysis. It checks the effective built-in OpenAI provider, returned model and `account/read` before the turn and checks the account again after it. Sign-in updates during a turn can make the method unclear. A switch **between** attributable turns gives **Mixed methods**. Custom gateways are unsupported. [Provider credentials can override a login](https://learn.chatgpt.com/docs/auth), and [non-interactive environment overrides](https://learn.chatgpt.com/docs/non-interactive-mode) depend on the client. The launcher strips key and endpoint overrides. It never reads global session totals or attaches to another chat.

In that single-turn provider thread, only `thread/tokenUsage/updated` for the returned thread and turn count. A fresh thread has one turn. Its cumulative total already includes the last update. Duplicate notifications and accepted batch replays add nothing. Separate attempts, including rejected judgments, consume work. Interrupted requests, inconsistent counters or unmeasured batches leave coverage incomplete. A legacy or stale receipt cannot imply zero usage. Counts cover reviewer turns only, excluding the coordinating chat, local preparation and unrelated work.

The runtime saves a run and inventory binding, eligible counts, method, supported model, coverage flags, token counters and hashed turn identifiers with the local checkpoint. The browser receives a summary. No provider credentials, account details, prompts, raw events or thread identifiers are added to usage records. Normal review decisions and user edits stay in their usual files.

## Read the numbers

* **Raw tokens** = input + output. Cached input is included in input. [Reasoning tokens](https://developers.openai.com/api/docs/guides/reasoning/) are included in output.
* **Scope and calculation** keeps [pc-work-v1](../benchmarks/README.md). Weighted units = uncached input + 0.05 × cached input + 5 × output. A photo-only scope uses 100 eligible photos, a video-only scope uses one source minute and a mixed scope uses the run total. Estimates have separate weights and no cache discount. These reference units do not affect review eligibility or judgments.

## 在工作台查看本轮用量

普通复核结束后，工作台的 **本轮核验摘要** 直接显示 Token 效率或无法显示的原因。打开 **核验详情** 可查看核验范围，点击 **查看 AI 如何给出这些建议 →** 可了解复核流程。打开 **用量明细** 可查看计数，展开 **统计范围与计算方法** 可了解算法。无法实测或估算时，打开 **用量说明** 可查看原因。无需额外指令。暂停和接续保留同一份记录，从头分析则另起一轮。重新打开文件夹只读取本地结果，不调用模型，也不以当前登录方式改写历史。

**用量不可用** 表示本轮缺少可核对的用量记录，匹配的留存资料也不足以估算。这不影响复核结果。普通助手分析可自动匹配本轮对应的 Codex 记录。其他宿主可按请求提供与本轮及当前批次绑定的计数。Codex 可以使用 ChatGPT 账号或 API 密钥，仅凭登录或密钥无法确认用量。直接调用 OpenAI Responses API 时，可使用接口返回的用量。直接调用和本地估算都无需 Codex。即使调用方式或价格未知，已有实测数值仍会显示。

**实测** 指可归属到本轮判断的回复用量。普通 Codex 提交会尝试只读当前会话中对应命令的用量记录，包含该回复的输入上下文，不含其他对话或准备步骤。无法据此确认登录方式和价格。只有部分回复可计量时，实测与未计量部分的估算分开展示。重复提交已接收的回执不会重复计数。

**估算** 按可见文本、编号图、预览图和提交的判断计算。pc-payload-v1 按文字片段和 32 像素方块估算输入，输出按五倍加权，结果最多保留两位有效数字。不含隐藏上下文、缓存折扣、内部推理和音频波形。旧版已核验结果在本轮与素材记录匹配时，可用留存的选片、理由与事件重建部分工作量。可能包括沿用的判断，不能与实测相加。材料不足时保留未知，不视为零。

照片、事件和实况照片复核会核对原文件和预览，只发送去除元数据的编号图。原文件或预览已变化、旧预览无法验证时，请在本机检查。相似组复核中断后，先恢复进度，再单独确认下一批费用。

每张照片的用量含照片、实况声音和分组复核。每分钟原视频的用量只含视频复核，事件整理与无法归属的请求单列。原视频时长和采样帧按符合条件的视频去重。每帧用量需要完整的采样帧数。视频复核用时来自计时报告，不重复累加分项，也不计本地准备时间。

输入含缓存，输出含推理。缓存占比只统计输入和缓存同时已知的请求，按总量相除。例如两条记录分别为 100/100 和 0/900，第三条没有缓存计数，显示 10%，覆盖 2/3。未缓存输入同样只用配对记录。部分用量除以原始符合条件的素材数，不外推缺失值。分母为零或资料缺失时显示未知。

同批证据再次提交不代表缓存命中。多个提交共用一条回复时用量只记一次，阶段和视频需一致才能归属。冲突的计数保留未知。重复输入只统计完全用于重复提交的回复，已经计入总数。时间明细只显示本轮数据，输入量不能证明上下文占用。加权单位保留在计算方法中，不估算费用。旧记录保留可验证的总量和计时，无法回填阶段与缓存。使用素材副本启动新一轮即可核对完整明细。诊断包的 `review-usage.json` 和按视频序号汇总的明细不包含原文、文件路径或会话标识。
