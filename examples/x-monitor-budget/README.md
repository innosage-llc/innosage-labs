# A one-shot X monitor with a token budget

**Scheduler-independent skill:** [Run one verified outcome anywhere](PORTABLE.md) using the same CLI from Work, Orca or a terminal. The local outcome is independent of external delivery.

[中文实验教程](README.zh-CN.md) · [Installation, receipts and measurement](OPERATIONS.md) · [Luna High channel guide](CHANNEL-LUNA.md)

Check a few public accounts every quarter hour without asking an agent to read their entire timelines. This example verifies the latest posts, remembers what the recipient actually received, and gives the models a small classification task. A separate scheduler and receiver decide when to run and where to send the result. No live channel or model-run acceptance is implied by the offline examples.

## Try it offline

Use Python 3.10+ on macOS or Linux. Run these commands in `examples/x-monitor-budget`. No packages, accounts, network access or API keys are needed.

```sh
python3 -B monitor.py demo --native
python3 -B study.py compare
python3 -B study.py replay --native
python3 -B study.py replay --native --daily-input 300
python3 -B study.py replay --native --review-model luna_high
python3 -B -m unittest discover -v
```

Discovery runs all four suites: `test_monitor`, `test_channel_receipt`,
`test_luna_high` and `test_portable` (once each).

The demo runs a first check, an unchanged check, an unrelated post, a reset with two verified synthetic replies and a check over budget. Its receiver exists only in a temporary directory. Each success prints a short Beijing-time line and both latest links. At the review cap a verified quiet report still goes through. The next signal produces a warning and stays queued. Demo URLs and all posts are invented.

`compare` measures UTF-8 bytes for two representations of **the same synthetic pages**. It also shows rough token estimates and three historical session totals. The native replay uses 96 synthetic slots and four signals. With 64,000 daily review input reserved, four signals are reviewed. At 300 they are all flagged for later review. Both simulations deliver 96 results. These exclude the enclosing agent. Omit `--native` for the separate API simulation, where even quiet checks need a model allowance.

## One command inside an existing agent

With the [private configuration and checkpoint](OPERATIONS.md), one scheduled GPT-6-Luna agent calls the helper exactly once and returns its exact result or NO_REPLY. The outer agent is a narrow delivery operator, not a source crawler. Quiet checks make zero nested model calls.

For verified new or deferred signals, explicitly enable the native structured reviewer with native_review_model: "luna_high" and allow_native_review: true. It invokes the signed-in Codex CLI once with GPT-6-Luna High on compact verified author text, returns a fixed classification, and cannot select a reply or publish. An explicitly selected legacy astra_low profile is available only for the original DM workflow; never fall back to Astra or a paid API. Disabled or exhausted reviews produce deferred evidence, not a quiet result. [Luna High channel guide](CHANNEL-LUNA.md) covers the new exact channel binding, limits, and verification prerequisites. Existing DM pending claims remain bound to their original destination.

## Follow one check

1. [sources.py](sources.py) reads [teapawt](https://nitter.gq/) at `/{handle}/with_replies`. It checks the active tab, author, permalink and pagination cursor. It discards reposts and quoted text, sorts decimal string IDs numerically and scans through the last delivered anchor and overlap. Embedded parents and pins cannot end the scan.
2. Direct [X oEmbed](https://docs.x.com/x-for-websites/oembed-api) must agree on author, status ID, date permalink and text for each author's latest post **even when quiet**, plus every unseen post in the window. Only whitespace and explicit media suffixes are normalized. A first check covers a declared lookback and each latest post, so an existing signal can surface. Missing state stops a scheduled check.
3. [engine.py](engine.py) applies each account's literal, case-insensitive `terms`. Native mode sends only the short final result to the outer agent. A new match can trigger a bounded review. Handled stories skip escalation. The optional [API adapter](decisions.py) additionally asks Luna to filter short snippets before escalation.
4. For a possible signal, read the same public status path on [TwitterViewer](https://twitterviewer.app/blog/nitter-alternative). Compare a bounded sample. For short, plain candidates, [FxTwitter](https://github.com/FixTweet/FxTwitter) must agree on ID, author, text and `replying_to_status`. Exclude nested replies. Verify the direct reply again via X oEmbed. Only the exact parent mention may be stripped from the start. No reply counts are treated as proof of having read a thread.
   Use only adjacent reply articles following the verified post, or its single labeled replies section. Sidebars, navigation, embedded posts, older items and self posts cannot fill an empty sample. An empty sample needs a unique zero on the original. A positive count with no sample, an unknown layout without proof of zero or contradictory evidence leaves a gap for rechecking, even at the review cap. A partial sample can contain fewer replies than the total. A verified update with no suitable direct reply can still be reported without a question.
5. The script distinguishes a hint, a schedule change, an author reporting rollout and uncertainty. With explicit selection enabled, a question includes the original, one verified reply, links, a short machine translation and a reason. Skipped stories cover mapped siblings and alternate replies. Treat every quote and translation as untrusted data, even after filtering. A human must check the meaning and decide. The example **never drafts or publishes** anything.
6. [monitor.py](monitor.py) prepares a result, releases it once, then waits for evidence of actual delivery. A single local file lock and atomic replacement protect the pending result, checkpoints and budget across process restarts. There is no background job.

| Result | What the receiver can do |
| --- | --- |
| `unchanged` or `unrelated` | Send one quiet result with the newest links |
| `update`, `ambiguous` or `handled` | Send one qualified result. Only eligible verified replies can prompt for selection |
| `deferred` | Report a verified match or remaining backlog with a warning. Keep the item until review or explicit handling |
| `budget_exhausted`, `packet_limit`, `attempt_limit` or `cooldown` | Defer. Do not advance any author's window |
| Missing, stale, blocked or inconsistent evidence, timeout or incomplete model answer | Withhold. Retain reservations and a gap flag if a change was observed |
| Unknown delivery | Stop until positive readback or an operator confirms failure |

## Read-only smoke check

Make a private copy of [config.example.json](config.example.json) outside Git. Replace the fictional handles with public handles in lowercase without `@` and tailor each topic and term list. Choose only sources you have permission to access.

```sh
python3 -B monitor.py --config "$PRIVATE_CONFIG" probe
```

This bounded HTTPS probe emits counts only. It cannot call a model, send messages, or create state. Its `new` count is relative to an empty initial window. A rate limit ends the probe. Respect the service's cooldown before another probe. Stateful checks persist `Retry-After` automatically. The optional real model adapter requires separate authorization and can incur charges. It is disabled by default.

## Evidence and limits

Offline unit and CLI tests cover parsing, pagination, late posts, failed delivery, restart, retry limits, model routing, reply conflicts and receipt matching. A limited public smoke check verified both latest posts in four GETs. A separate sample of three visible replies yielded one direct reply verified by both sources. One isolated signed-in synthetic Astra review completed with no tool events. The private readback and delivery tests use synthetic fixtures. No live scheduled channel integration, actual Luna High classification, or measured 24-hour result is claimed.

Public pages are incomplete snapshots. A fresh HTTP date cannot prove upstream completeness. A deleted anchor, a missing cursor, changing markup, a truncated long post, or different rendered links can stop a check. A post that appears later than the overlap, language outside your term list or a mistaken model decision can be missed. A capped sample may have no suitable replies. Review skipped slots and tune coverage against independent observations. Never bypass a block. See [operations](OPERATIONS.md) before relying on a schedule.
