"""Bounded Moonrise control. Only --once --allow-paid permits a real provider."""

import base64
from contextlib import ExitStack, contextmanager
from importlib.metadata import version
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
from unittest.mock import patch

from backend import protocol, reviewer
from backend.jobs import Job
from backend.review_support import transport
from backend.sdk_smoke import stream
from .moonrise import contrast, ids, make, rows
from .reference import require
from .trial import Evidence, OfflineOnly

PREFERENCE = (
    "Choose one photo of this print for a large catalogue reproduction. "
    "Prioritize how clearly the individual engraved lines inside the silver moon are resolved "
    "over small differences in framing."
)


def verdict(evidence, winner):
    return [
        dict(
            asset=name,
            event="Print study",
            scene="Moonrise",
            quality=[],
            reason="Synthetic test of the comparison contract.",
            pick=name == winner,
            startMs=0,
            endMs=0,
            highlight=None,
            evidence=[r["id"] for r in evidence if r["asset"] == name],
        )
        for name in ids
    ]


def respond(payload, key, *, guard):
    """Offline SSE only. Read the detail pixels instead of encoding a winning alias."""
    with guard():
        require(
            key == "offline"
            and payload["model"] == "gpt-6-luna"
            and payload["reasoning"]["effort"] == "medium",
            "wrong SDK request",
        )
        content = payload["input"][0]["content"]
        job = json.loads(content[0]["text"])
        evidence = job["evidence"]
        if not job["instruction"]:
            return stream(
                dict(
                    decisions=verdict(evidence, None),
                    requests=[],
                    comparison=dict(basis="overview", targets=[]),
                )
            )
        targets = [dict(asset=a, region=[0.37, 0.28, 0.26, 0.27]) for a in ids]
        comparison = dict(basis="detail", targets=targets)
        if not job.get("comparisonTargets"):
            requests = [
                dict(asset=a, kind="detail", crop=None, startMs=0, endMs=0, timesMs=[]) for a in ids
            ]
            return stream(dict(comparison=comparison, requests=requests, decisions=[]))
        require(targets == job["comparisonTargets"], "targets changed")
        sample = {}
        for row in evidence:
            if row["kind"] == "detail":
                image = content[row["imageNumbers"][0]]["image_url"].split(",", 1)[1]
                name = row["asset"]
                sample[name] = contrast(base64.b64decode(image, validate=True), ids.index(name))
        require(
            len(sample) == 2 and min(sample.values()) < 8 and max(sample.values()) > 40,
            "missing discriminating signal",
        )
        return stream(
            dict(
                comparison=comparison, requests=[], decisions=verdict(evidence, max(sample, key=sample.get))
            )
        )


@contextmanager
def stub():
    with (
        patch.object(reviewer, "os", SimpleNamespace(environ={"OPENAI_API_KEY": "offline"})),
        patch.object(transport, "_send", respond),
    ):
        yield


def attach(job, media, parts, kind):
    for req in job.view["requests"][:]:
        require(req["asset"] in ids and req["kind"] == kind and not req["timesMs"], "scope")
        (data,) = media.render(req, False)
        parts[req["id"]] = protocol.decode_upload(req, [base64.b64encode(data).decode()])
        job.accepted(req, len(data), 0, None)
    return job.params(parts)


def prior(media):
    """The same unlocked non-picks used to seed the historical reassessment."""
    body = dict(
        id="8ae3b9e7-a419-4555-b82e-76055d3628ba",
        audio=False,
        assets=[{k: v for k, v in r.items() if k not in ("file", "motion")} for r in rows],
    )
    protocol.validate_create(body)
    job = Job.new(body, "live", "OpenAI", 0)
    params = attach(job, media, {}, "preview")
    result = verdict(params["evidence"], None)
    for decision in result:
        decision.pop("highlight")
        decision.update(locked=False, reason="Similar views of the same print.")
    job.prepare()
    job.finish(
        dict(
            decisions=result,
            requests=[],
            usage=protocol.USAGE.copy(),
            comparison=dict(basis="overview", targets=[]),
        ),
        params,
    )
    job.sync(0)
    require(job.view["status"] == "complete", "invalid setup")
    return job


def run(*, paid=False, reverse=False):
    require(not (paid and reverse), "control is offline only")
    require(
        (transport.MODEL, transport.EFFORT, transport.OUTPUT_LIMIT) == ("gpt-6-luna", "medium", 8192),
        "settings changed",
    )
    report = dict(
        model=transport.MODEL,
        effort=transport.EFFORT,
        sdk=version("openai-codex"),
        mode="provider" if paid else "scripted SSE",
        actualBilledUsd=None if paid else 0,
        turns=0,
        requests=[],
        detailRequests=0,
        sends=[],
        usage=[],
        status="gap",
        appDirectedDetails=0,
        originals=0,
        audioBytes=0,
        citationCheck=False,
        verifiedRoundTrip=False,
        verifiedComparison=False,
        correctPick=False,
    )
    with tempfile.TemporaryDirectory() as tmp, ExitStack() as stack:
        if not paid:
            stack.enter_context(stub())
        index = int(reverse)
        make(Path(tmp), (index,))
        media = Evidence(Path(tmp) / str(index), rows)
        job = prior(media)
        # The strict choice only controls what the server can accept. No winner,
        # expected evidence, regions or comparison mode are added to the prompt.
        job.action(
            dict(action="compare", assets=list(ids), revision=job.view["revision"], instruction=PREFERENCE)
        )
        parts = {}
        for turn in (1, 2):
            params = attach(job, media, parts, "preview" if turn == 1 else "detail")
            if turn == 2 and not job.supports_followup(params):
                break
            job.prepare()
            report["turns"] = turn
            report["sends"].append([len(row["data"][0]) for row in params["evidence"]])
            try:
                result = reviewer.review(**params)
            except transport.ModelUnavailable:
                return dict(report, status="Luna Medium or account settings unavailable")
            except reviewer.ReviewError as error:
                report["usage"].append(error.usage)
                return dict(report, status="rejected")
            report["usage"].append(result["usage"])
            requests = result["requests"]
            report["requests"].extend(requests)
            report["detailRequests"] += sum(r["kind"] == "detail" for r in requests)
            job.finish(result, params)
            job.sync(turn)
            if (
                job.view["status"] == "waiting"
                and turn == 1
                and job.work.get("targets")
                and len(requests) == 2
                and {r["asset"] for r in requests} == set(ids)
            ):
                continue
            if job.view["status"] != "complete" or turn != 2:
                return report
            final = job.report()
            evidence = params["evidence"]
            require(
                final["evidenceMap"]
                == {r["id"]: {k: v for k, v in r.items() if k != "data"} for r in evidence},
                "citation mismatch",
            )
            observed = {
                r["asset"]: contrast(r["data"][0], ids.index(r["asset"]), r.get("crop"))
                for r in evidence
                if r["kind"] == "detail"
            }
            picks = [d["asset"] for d in final["decisions"] if d["pick"]]
            correct = picks == [ids[1 - index]]
            supported = (
                None not in observed.values()
                and observed[ids[index]] <= 8
                and observed[ids[1 - index]] >= 40
            )
            return dict(
                report,
                status="complete",
                citationCheck=True,
                verifiedRoundTrip=True,
                contrast=observed,
                picks=picks,
                correctPick=correct,
                verifiedComparison=correct and supported,
            )
        return report


if __name__ == "__main__":
    paid = sys.argv[1:] == ["--once", "--allow-paid"]
    if sys.argv[1:] and not paid:
        raise SystemExit("Invalid options. Run without arguments for offline controls.")
    if not paid:
        audit = OfflineOnly()
        sys.addaudithook(audit)
    try:
        reports = [run(paid=paid)]
        if not paid:
            reports.append(run(reverse=True))
            require(not audit.denied and all(r["verifiedComparison"] for r in reports), "offline check")
    except Exception:
        raise SystemExit("Comparison stopped. No retry. Check usage separately if live.") from None
    print(json.dumps(reports, indent=2))
