# A one-shot X monitor with a token budget

[中文实验教程](README.zh-CN.md) · [Installation, receipts and measurement](OPERATIONS.md)

Check a few public accounts every quarter hour without asking an agent to read their entire timelines. This example verifies the latest posts, remembers what the recipient actually received, and gives the models a small classification task. A separate scheduler and receiver decide when to run and where to send the result.

## Try it offline

Use Python 3.10+ on macOS or Linux. Run these commands in `examples/x-monitor-budget`. No packages, accounts, network access or API keys are needed.

```sh
python3 -B monitor.py demo
python3 -B study.py compare
python3 -B study.py replay
python3 -B study.py replay --daily-input 300
python3 -B -m unittest -v
```

The demo runs a first check, an unchanged check, an unrelated post, a reset with two verified synthetic replies and a check over budget. Its receiver exists only in a temporary directory. Each success prints a short Beijing-time line and both latest links. The last check withholds delivery. Demo URLs and all posts are invented.

`compare` measures UTF-8 bytes for two representations of **the same synthetic pages**. It also shows rough token estimates and three historical session totals. `replay` runs 96 synthetic slots in memory with a mock model. No model generated those numbers.

## Follow one check

1. [sources.py](sources.py) reads [teapawt](https://nitter.gq/) at `/{handle}/with_replies`. It checks the active tab, author, permalink and pagination cursor. It discards reposts and quoted text, sorts decimal string IDs numerically and scans through the last delivered anchor and overlap. Embedded parents and pins cannot end the scan.
2. Direct [X oEmbed](https://docs.x.com/x-for-websites/oembed-api) must agree on author, status ID, date permalink and text for each author's latest post **even when quiet**, plus every unseen post in the window. Only whitespace and explicit media suffixes are normalized. A first check covers a declared lookback and each latest post, so an existing signal can surface. Missing state stops a scheduled check.
3. [engine.py](engine.py) applies each account's literal, case-insensitive `terms`. [decisions.py](decisions.py) sends counts and at most 160 characters per match to GPT-6-Luna low. Only new plausible or ambiguous matches proceed to GPT-6.3-Astra low, one bounded evidence packet per post. Explicitly handled links skip escalation. A truncated snippet alone cannot dismiss a match.
4. For a possible signal, read the same public status path on [TwitterViewer](https://twitterviewer.app/blog/nitter-alternative). Compare a bounded sample. For short, plain candidates, [FxTwitter](https://github.com/FixTweet/FxTwitter) must agree on ID, author, text and `replying_to_status`. Exclude nested replies. Verify the direct reply again via X oEmbed. Only the exact parent mention may be stripped from the start. No reply counts are treated as proof of having read a thread.
5. The script distinguishes a hint, a schedule change, an author reporting rollout and uncertainty. It will not turn a reader's wish into a release. With explicit selection enabled, a question includes the original, one verified reply, links, a short machine translation and a reason. Recent coverage suppresses repeated questions. A human must check the translation and decide. The example **never drafts or publishes** anything.
6. [monitor.py](monitor.py) prepares a result, releases it once, then waits for evidence of actual delivery. A single local file lock and atomic replacement protect the pending result, checkpoints and budget across process restarts. There is no background job.

| Result | What the receiver can do |
| --- | --- |
| `unchanged` or `unrelated` | Send one quiet result with the newest links |
| `update`, `ambiguous` or `handled` | Send one qualified result. Only eligible verified replies can prompt for selection |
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

Offline unit and CLI tests cover parsing, pagination, late posts, failed delivery, restart, retry limits, model routing, reply conflicts and receipt matching. A limited public smoke check verified both latest posts in four GETs. A separate sample of three visible replies yielded one direct reply verified by both sources. No live model, private readback, scheduled delivery or 24-hour result was tested.

Public pages are incomplete snapshots. A fresh HTTP date cannot prove upstream completeness. A deleted anchor, a missing cursor, changing markup, a truncated long post, or different rendered links can stop a check. A post that appears later than the overlap, language outside your term list or a mistaken model decision can be missed. A capped sample may have no suitable replies. Review skipped slots and tune coverage against independent observations. Never bypass a block. See [operations](OPERATIONS.md) before relying on a schedule.
