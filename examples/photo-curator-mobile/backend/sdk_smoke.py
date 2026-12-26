"""Two-turn Sunny Park comparison. Default path uses a local Responses stub."""

import argparse
import base64
from contextlib import ExitStack
from importlib.metadata import version
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
from unittest.mock import patch

from fixtures.reference import compare, require
from fixtures.trial import Evidence, OfflineOnly
from fixtures.weekend import generate, manifest

from . import reviewer
from .review_support import transport


def stream(reply):
    """Minimal Responses SSE sequence with deterministic usage and no model."""
    item = dict(id="msg_test", type="message", role="assistant", status="completed",
                content=[dict(type="output_text", text=json.dumps(reply), annotations=[])])
    usage = dict(input_tokens=100, input_tokens_details=dict(cached_tokens=40),
                 output_tokens=20, output_tokens_details=dict(reasoning_tokens=0), total_tokens=120)
    events = [
        dict(type="response.created", response=dict(id="resp_test", status="in_progress")),
        dict(type="response.output_item.done", output_index=0, item=item),
        dict(type="response.completed", response=dict(id="resp_test", status="completed",
                                                     output=[item], usage=usage)),
    ]
    return b"".join(f"event: {e['type']}\ndata: {json.dumps(e)}\n\n".encode() for e in events)


class Stub:
    """Checks the exact images that survived the App Server before responding."""

    def __init__(self, evidence):
        self.evidence = evidence
        self.calls = 0

    def __call__(self, payload, key, *, guard):
        with guard():
            return self.respond(payload)

    def respond(self, payload):
        self.calls += 1
        parts = payload["input"][0]["content"]
        images = [base64.b64decode(p["image_url"].split(",", 1)[1], validate=True)
                  for p in parts if p["type"] == "input_image"]
        require(images == [row["data"][0] for row in self.evidence], "wrong images")
        require(len(images) == 2 + self.calls, "unexpected evidence count")
        if self.calls == 1:
            request = dict(kind="detail", asset="a001", startMs=0, endMs=0, timesMs=[], crop=None)
            return stream(dict(requests=[request], decisions=[],
                               comparison=dict(basis="overview", targets=[])))
        require(self.calls == 2 and images[0] != images[-1], "missing detail")
        answers = []
        for name, tags in (("a001", []), ("a002", ["blur"]), ("a003", ["expression"])):
            refs = [r["id"] for r in self.evidence if r["asset"] == name]
            answers.append(dict(asset=name, pick=not tags, event="Sunny Park", scene="Portraits",
                                quality=tags, reason="Scripted burst comparison.", evidence=refs,
                                startMs=0, endMs=0, highlight=None))
        return stream(dict(requests=[], decisions=answers, comparison=dict(basis="overview", targets=[])))


def run(*, paid=False):
    rows = manifest()[:3]
    assets = [dict(audioEnabled=False, **{k: row[k] for k in (
        "id", "kind", "durationMs", "day", "minute", "available"
    )}) for row in rows]
    evidence = []
    with tempfile.TemporaryDirectory() as directory, ExitStack() as stack:
        base = Path(directory) / "sample"
        generate(base, "small")
        media = Evidence(base, rows)
        if not paid:
            stack.enter_context(patch.object(transport, "_send", Stub(evidence)))
            stack.enter_context(patch.object(reviewer, "os", SimpleNamespace(
                environ={"OPENAI_API_KEY": "local-test-only"})))

        def attach(request):
            data = media.render(request, False)
            evidence.append(dict(request, data=data, id=f"r{len(evidence) + 1}"))

        for asset in assets:
            attach(dict(kind="preview", asset=asset["id"], startMs=0, endMs=0, timesMs=[]))
        usage = dict(input=0, output=0, elapsedMs=0, usd=0.0)
        attachments = transferred = 0
        for turn in (1, 2):
            result = reviewer.review(
                assets=assets, evidence=evidence, previous=[], remaining=9,
                instruction="Compare this burst. Check a001 focus with one detail before deciding.",
            )
            for key in usage:
                usage[key] += result["usage"][key]
            attachments += len(evidence)
            transferred += sum(len(row["data"][0]) for row in evidence)
            if not result["requests"]:
                break
            require(turn == 1 and len(result["requests"]) == 1, "follow-up limit")
            request = result["requests"][0]
            require(request["kind"] == "detail" and request["asset"] == "a001", "out of scope")
            attach(request)
        summary = compare(result["decisions"])
        if not paid:
            require(turn == 2 and summary["burstComparisons"] == 2, "incomplete check")
        return dict(
            mode="OpenAI paid synthetic" if paid else "Local Responses stub, scripted judgments",
            sdk=version("openai-codex"), model=transport.MODEL, effort=transport.EFFORT, rubric="curation-v3",
            reviewed=len(result["decisions"]), turns=turn, detailRequests=turn - 1,
            imageAttachments=attachments, jpegBytesIncludingResends=transferred,
            originals=0, audioBytes=0, externalCalls=turn if paid else 0,
            billedUsd=None if paid else 0, usage=usage, usdPerMillion=reviewer.RATES,
            usageBasis="Provider tokens, estimated cost" if paid else "Stub tokens, simulated cost",
            **summary,
        )


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--allow-paid", action="store_true",
                        help="Allow up to two billed OpenAI calls on generated images only")
    args = parser.parse_args()
    if not args.allow_paid:
        offline = OfflineOnly()
        sys.addaudithook(offline)
    try:
        report = run(paid=args.allow_paid)
        if not args.allow_paid:
            require(not offline.denied, "unexpected outbound request")
    except Exception:
        warning = " Check provider usage before retrying." if args.allow_paid else ""
        raise SystemExit("Synthetic SDK check failed." + warning) from None
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
