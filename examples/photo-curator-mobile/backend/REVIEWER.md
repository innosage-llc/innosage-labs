# Private Codex reviewer

Use the live reviewer when a paired phone has authorized OpenAI processing and
the server owner has approved the cost. Keep the server in `--mode fixture`
for the free demo. Replay lives in [replay.py](replay.py) and makes scripted
choices. The live reviewer has no replay or alternate-provider fallback.

## Verify without a provider account

Start in `examples/photo-curator-mobile` with a fresh virtual environment,
the adjacent v2.1 sample and FFmpeg available. Install from the shared
[requirements](requirements.txt). The checks never require an OpenAI key.

```sh
python -m pip install -r backend/requirements.txt
python -m pip check
python -m unittest backend.test_reviewer
python -m backend.sdk_smoke
python -m fixtures.codex_replay
```

- The first smoke uses three generated Sunny Park burst previews. The real
  SDK launches its bundled App Server over stdio. A local Responses stub checks
  the exact JPEGs, requests a001 detail and returns three scripted decisions
  after the batch resumes in a new thread. The JSON reports attachments including
  resends, bytes, comparison counts, elapsed milliseconds, simulated usage and
  zero charges. A missing SDK, failed transport or mismatched image fails the run.
- The second exercise goes through the HTTPS service, with the same private
  SDK path and a scripted provider for all 11 mixed assets. Compare coverage,
  burst relationships, paired Live Photo, time ranges and transfer sizes
  against the [desktop baseline](../fixtures/baseline.json). The stub scripts
  both the requests and judgments. These checks establish transport and
  validation only. Neither measures model taste, live API compatibility or
  hardware behavior.
- The synthetic runners need a full example checkout. The service needs only
  the backend and its dependencies. Tested locally on macOS with Python
  3.14.7, `openai-codex` and `openai-codex-cli-bin` 0.177.4, Pydantic 2.14.4,
  Pillow 13.0.0, cryptography 51.0.1 and qrcode 8.3.1. The
  [official Python SDK](https://github.com/openai/codex/tree/main/sdk/python)
  and bundled CLI are distributed separately under Apache-2.0. Keep the
  matching versions together. Recheck actual wire inputs before upgrading.

## Explicit paid synthetic check

Only the server owner should inject `OPENAI_API_KEY` into the server process
from a secret store. Use a dedicated project with appropriate limits. Never
put a key in the command line, QR, repository, phone or report. In a trusted
environment with that key already provided, the following command **allows
up to two billed OpenAI requests** on the three generated portraits.

```sh
python -m backend.sdk_smoke --allow-paid
```

The sample invites a closer check of a001. A direct final answer is possible.
Inspect `detailRequests` before claiming a live detail round trip. An out-of-scope
request or a further request on turn two fails the check. The command accepts
no media path, provider URL or model override. It reports estimates, never a
provider invoice. No paid call was performed for the local verification below.

For the paired service, start with a private state directory and a fresh
private QR destination. The loopback example serves local clients only.

```sh
python -m backend.server --state .state/live --host 127.0.0.1 --port 8743 \
  --mode live --qr-file .state/live/pair.json
```

Starting the service selects a provider. Authorizing a live job, retry or
reassessment can incur charges. The service owns pairing, retention, media
expiry, deletion and durable attempt limits. Stop it with Ctrl-C.

## Review contract and evidence

[reviewer.review](reviewer.py) accepts keyword-only `assets`, `evidence`,
`instruction`, `previous`, `remaining` and a server-side `guard`. The service first persists an attempt
and passes 1–8 available assets in order. Each carries the internal
`audioEnabled` flag. Evidence is a list of accepted [v1](../contracts/README.md)
requests with IDs and ordered `data` arrays of bytes. A still requires its
preview, a video its timed frames and a Live Photo both. The reviewer verifies
IDs, limits, JPEG metadata, dimensions, sample times and consent before
dispatch. It sends a numbered manifest followed by the corresponding
[SDK image inputs](https://github.com/openai/codex/blob/main/sdk/python/docs/api-reference.md).
Previous titles, selections and locks provide continuity across fresh turns.
Previous images, reasons and account state stay out of this context.

The bundled [skill](review_support/SKILL.md) is an English adaptation of
[Photo Curator v2.1 at 14d763e](https://github.com/innosage-llc/innosage-labs/tree/14d763ebf65c331037e5f9a27de91a148b657c73/examples/is-photo-curator-v2.1/skill/is-photo-curator),
including its `curation-v3` editorial rubric, review, video, sound and event
guidance. Copyright 2026 InnoSage LLC, [MIT](../LICENSE). The mobile version
replaces desktop folder and command operations with scoped requests. Its
full text becomes the thread's base instructions on every turn. The picture
order, editorial feedback and earlier titles are data. Model text cannot
authorize tools, file access, audio or extra assets.

A successful call returns one v1 usage record and one of two outcomes.

- `decisions=[]` with up to eight validated detail, clip or opt-in audio
  requests. The server assigns new IDs. Only one request per kind per asset
  is allowed. Follow-ups resend the accepted batch with the new evidence.
- `requests=[]` with a decision for every batch asset, including non-picks.
  All evidence IDs must match the asset exactly. The reviewer protects
  locks, the six quality tags and the remaining 0–9 still/Live Photo slots.
  A timed highlight needs three distinct ordered observations from one
  supplied frames or clip request, a category and three phases. The v1
  reason retains those times and phases. A whole take uses zero endpoints.

The model sees sampled frames. It cannot watch the original or hear sound.
With consent, the backend derives 500 ms peak and RMS measurements from a
short PCM upload and sends only the numeric cues. Affected reasons say
“sound levels only, no listening.” Neither a transcript nor a speaker or
sound classification is produced. Revoke audio to withhold future cues.
Validation catches common listening claims, fabricated IDs, duplicates,
malformed ranges and missing coverage. It cannot certify the truth of
every sentence or the continuity between samples. Check the local clip
before adopting a highlight.

## Isolation, limits and cost

- A fresh isolated Python process uses a disposable home, explicit environment,
  ephemeral credentials and an ephemeral read-only thread. It starts the
  [private App Server](https://developers.openai.com/codex/app-server/) over
  stdio. No consumer account, project instructions, inherited Codex profile,
  telemetry, search or approval escalation is needed. The SDK receives a
  single-use local capability through its API-key login flow. The actual
  OpenAI key stays in the service.
- A per-turn authenticated loopback endpoint verifies the SDK's submitted
  skill, schema, manifest and image sequence. It forwards only those allowed
  inputs to the fixed OpenAI Responses HTTPS endpoint with the server key,
  no tools, `store=false`, no redirects and no retry. It passes only completed
  text responses and usage back through the SDK. The macOS child requires
  `sandbox-exec` and can connect only to its local port. On Linux, use an
  isolated host with enforced egress restrictions. The macOS network sandbox
  does not apply there. Managed Codex installations are unsupported.
- Local temporary files are removed when the turn exits. A host crash can
  leave private temporary directories behind. Removing a server job cannot
  withdraw a request already sent. OpenAI's [data controls](https://developers.openai.com/api/docs/guides/your-data)
  describe separate abuse-monitoring retention, generally up to 30 days,
  with policy and account exceptions.
- The server rechecks device scope, attempt identity, consent and evidence
  expiry after SDK preparation and again before writing the provider request.
  The final write and changes to consent are serialized. A cancellation that
  arrives during an upload cannot recall it. The server discards stale replies.
  A retry names the exact failed revision the owner approved.
- Each turn accepts at most 28 MiB of decoded evidence and 160 images. The
  SDK process deadline is 90 seconds, with at most one provider POST and
  8,192 output tokens. [Job limits](jobs.py) allow two follow-up rounds,
  three attempts per step and 64 persisted attempts per job. These limits
  do not guarantee a dollar ceiling across jobs.
- [GPT-5.4 mini standard rates](https://developers.openai.com/api/docs/models/gpt-5.4-mini/)
  used here are USD 0.75 per million uncached input tokens, 0.075 cached
  and 4.50 output. The estimate uses SDK totals, subtracts cached input
  before pricing uncached tokens and includes output reasoning tokens once.
  For example, 10,000 uncached input and 1,000 output tokens yield USD 0.012.
  Image charges are reflected in model input tokens. Recheck rates and
  project terms before running. Elapsed time includes local setup and review.
- A missing key, rejected media, refusal, incomplete stream, timeout, missing
  usage or invalid answer raises a sanitized `RuntimeError`. The subclass
  `ReviewError` includes measured `usage` when a completed answer fails
  validation. Interrupted or rejected attempts may be billed outside the
  displayed totals. Inspect provider usage and job state before explicit
  retry. Never fall back to replay to complete a live job.

## Local verification record

On 2026-12-26, all tests and captures here ran through
`with-build-scratch run --` with the prepared environment active.
The initial `python -m unittest backend.test_reviewer` failed importing the
missing reviewer. The first matched run rejected inherited JPEG comments.
The fixture now clears them before encoding. Two later tests reproduced
acceptance of a refusal and an unsupported claim about hearing speech.

The same unit command passed 18 tests after fixes, including two private
threads behind one HTTPS job and a restart. The default
`python -m backend.sdk_smoke` passed with three reviewed portraits, one detail,
seven JPEG attachments including resends, 51,579 bytes and two scripted
comparisons. With external connections blocked for the SDK the two turns
took 995 ms. The stub reported 200 input tokens including 80 cached and
40 output tokens,
USD 0.000276 simulated and USD 0 billed. The mixed check
`python -m fixtures.codex_replay` passed with 11 reviewed assets, three videos,
four turns and 384,246 JPEG bytes including resends in 2,463 ms. Both tests
in `python -m unittest discover -s tests -p test_boundary.py` also passed,
including rejection of the unauthorized audio request. These are local sample
measurements. Elapsed times and encoded byte sizes vary by host.
