"""Public regressions for #382. No model, key, network or private media required."""

import hashlib
from io import BytesIO
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from PIL import Image

from backend.jobs import Job
from backend.protocol import USAGE, Error
from backend.review_support import transport
from backend.sdk_smoke import stream
from fixtures.focus import PREFERENCE, prior, run
from fixtures.moonrise import make, rows, contrast, ids
from fixtures.trial import Evidence


def direct(params, winner):
    # Reconstruct only the public result shape and citations. No provider text was retained.
    return dict(
        decisions=[
            dict(
                asset=a["id"],
                event="Print study",
                scene="Moonrise",
                quality=[],
                reason="Framing is visible.",
                pick=a["id"] == winner,
                locked=False,
                startMs=0,
                endMs=0,
                evidence=[r["id"] for r in params["evidence"] if r["asset"] == a["id"]],
            )
            for a in params["assets"]
        ],
        requests=[],
        usage=USAGE.copy(),
    )


def stage(job, media, parts):
    for req in job.view["requests"][:]:
        data = media.render(req, False)
        parts[req["id"]] = data
        job.accepted(req, len(data[0]), 1, None)
    job.prepare()
    return job.params(parts)


def plan(crop=None):
    requests = [dict(asset=name, kind="detail", timesMs=[], startMs=0, endMs=0) for name in ids]
    if crop:
        for request in requests:
            request.update(crop=crop)
    targets = [dict(asset=a, region=[0.38, 0.3, 0.24, 0.25]) for a in ids]
    return dict(
        comparison=dict(basis="detail", targets=targets),
        decisions=[],
        requests=requests,
        usage=USAGE.copy(),
    )


def start(media):
    job = prior(media)
    job.action(
        dict(action="compare", assets=list(ids), instruction=PREFERENCE, revision=job.view["revision"])
    )
    parts = {}
    return job, stage(job, media, parts), parts


class Comparison(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        root = Path(tmp.name)
        make(root)
        cls.pair = [Evidence(root / str(i), rows) for i in (0, 1)]

    def test_actual_encoding_withholds_the_decisive_signal(self):
        for i, name in enumerate(ids):
            req = dict(asset=name, timesMs=[], startMs=0, endMs=0)
            previews = [m.render(dict(req, kind="preview"), False)[0] for m in self.pair]
            details = [m.render(dict(req, kind="detail"), False)[0] for m in self.pair]
            self.assertEqual(previews[0], previews[1])
            self.assertEqual(
                hashlib.sha256(previews[0]).hexdigest()[:12], ["b535949e645b", "acfb80acb312"][i]
            )
            self.assertEqual(contrast(previews[0], i), 0)
            self.assertLess(contrast(details[i], i), 8)
            self.assertGreater(contrast(details[1 - i], i), 40)

    def test_citations_alone_do_not_establish_a_fine_comparison(self):
        for media in self.pair:
            with self.subTest(frame=media.root.name):
                job = prior(media)
                old = job.view["decisions"]
                job.action(dict(action="reassess", instruction=PREFERENCE))
                batch = stage(job, media, {})
                job.finish(direct(batch, "a001"), batch)
                job.sync(2)
                self.assertEqual(job.view["decisions"], old)
                self.assertEqual(job.view["status"], "partial")

    def test_visible_preference_can_still_be_decided_directly(self):
        job = prior(self.pair[0])
        job.action(dict(action="reassess", instruction="Prefer the framing with more space on the right."))
        batch = stage(job, self.pair[0], {})
        result = direct(batch, "a001")
        result["comparison"] = dict(basis="overview", targets=[])
        job.finish(result, batch)
        job.sync(2)
        self.assertEqual(job.view["status"], "complete")
        self.assertTrue(job.decisions["a001"]["pick"])
        self.assertEqual(len(batch["evidence"]), 2)

    def test_luna_on_outgoing_provider_body(self):
        job = dict(instructions="rule", text="text", images=[], schema={})
        body = transport._payload(
            job,
            dict(
                model=transport.MODEL,
                reasoning={"effort": "medium"},
                text={"format": {"schema": {}}},
                input=[
                    dict(role="developer", content=[dict(text="rule")]),
                    dict(role="user", content=[dict(type="input_text", text="text")]),
                ],
            ),
        )
        self.assertEqual((body["model"], body["reasoning"]["effort"]), ("gpt-6-luna", "medium"))

    def test_mislabeled_preview_and_invalid_requests_cannot_replace_prior(self):
        media = self.pair[0]
        for bad in ("overview", "one", "foreign", "wrong-region", "insufficient", "direct"):
            with self.subTest(bad=bad):
                job, batch, _ = start(media)
                history = job.report()["evidenceMap"]
                result = plan()
                if bad in ("overview", "direct"):
                    result = dict(direct(batch, "a001"), comparison=result["comparison"])
                    if bad == "overview":
                        result["comparison"] = dict(basis="overview", targets=[])
                elif bad == "one":
                    result["requests"].pop()
                elif bad == "foreign":
                    result["requests"][0]["asset"] = "a100"
                elif bad == "wrong-region":
                    result["requests"][0]["crop"] = [0, 0, 0.2, 0.2]
                else:
                    result.update(comparison=dict(basis="insufficient", targets=[]), requests=[])
                result["usage"].update(input=100)
                job.finish(result, batch)
                self.assertEqual(job.view["status"], "partial")
                self.assertFalse(job.view["requests"])
                self.assertEqual(job.view["usage"]["input"], 100)
                self.assertEqual(job.report()["evidenceMap"], history)
                self.assertTrue(job.view["newWorkAllowed"])
                self.assertFalse(job.view["retryAllowed"])

    def test_followup_bound_to_both_regions_and_citations(self):
        media = self.pair[0]
        for change in (
            "drop",
            "replay",
            "enlarge",
            "substitute",
            "downgrade",
            "move",
            "cite",
            "both",
            "extra",
            "crop",
            "valid",
        ):
            with self.subTest(change=change):
                job, batch, parts = start(media)
                request = plan([0.18, 0.12, 0.62, 0.62] if change == "crop" else None)
                job.finish(request, batch)
                self.assertEqual(job.view["status"], "waiting")
                job = Job(*json.loads(json.dumps([job.view, job.work])))
                follow = stage(job, media, parts)
                rows = follow["evidence"]
                if change == "drop":
                    rows.pop()
                elif change == "replay":
                    rows[3]["data"] = rows[1]["data"]
                elif change == "enlarge":
                    out = BytesIO()
                    with Image.open(BytesIO(rows[0]["data"][0])) as im:
                        im.resize((1280, 960)).save(out, "JPEG", quality=86)
                    rows[2]["data"] = [out.getvalue()]
                elif change == "substitute":
                    rows[3]["data"] = rows[2]["data"]
                if change in ("drop", "replay", "enlarge", "substitute"):
                    self.assertFalse(job.supports_followup(follow))
                else:
                    self.assertTrue(job.supports_followup(follow))
                    result = dict(direct(follow, "a002"), comparison=request["comparison"])
                    if change == "downgrade":
                        result["comparison"] = dict(basis="overview", targets=[])
                    elif change == "move":
                        result["comparison"]["targets"][0]["region"] = [0, 0, 0.2, 0.2]
                    elif change == "cite":
                        result["decisions"][1]["evidence"].pop()
                    elif change == "both":
                        result["decisions"][0]["pick"] = True
                    elif change == "extra":
                        result = plan()
                    job.finish(result, follow)
                success = change in ("valid", "crop")
                self.assertEqual(job.view["status"], "complete" if success else "partial")
                self.assertEqual(job.decisions["a002"]["pick"], success)
                self.assertEqual(job.work["due"], 0)

    def test_decline_expiry_budget_and_locked_scope(self):
        for event in ("cancel", "expire", "limit"):
            job, batch, _ = start(self.pair[0])
            old = job.view["decisions"]
            if event == "limit":
                job.work["attempts"] = 64
            job.finish(plan(), batch)
            if event == "cancel":
                job.action(dict(action="cancel"))
            elif event == "expire":
                job.interrupt("failed", "expired")
            self.assertEqual(job.view["status"], "partial")
            self.assertEqual(job.view["decisions"], old)
            self.assertFalse(job.view["requests"])
            self.assertEqual(job.view["newWorkAllowed"], event != "limit")
            job.action(dict(action="lock", asset="a001"))
            job.sync(3)
            for pair in [list(ids), ["a002", "a002"], ["a002", "a100"]]:
                with self.assertRaises(Error):
                    job.action(
                        dict(
                            action="compare",
                            instruction=PREFERENCE,
                            assets=pair,
                            revision=job.view["revision"],
                        )
                    )
            self.assertTrue(job.decisions["a001"]["locked"])

    def test_bounded_entry_matches_both_orders(self):
        for reverse in (False, True):
            report = run(reverse=reverse)
            self.assertTrue(report["verifiedRoundTrip"] and report["verifiedComparison"])
            self.assertEqual(report["picks"], [ids[1 - int(reverse)]])
            self.assertEqual(report["turns"], 2)
            self.assertEqual(report["detailRequests"], 2)
            self.assertEqual(
                sum(
                    report[k] for k in ("originals", "audioBytes", "appDirectedDetails", "actualBilledUsd")
                ),
                0,
            )

    def test_bounded_entry_stops_on_refusal_or_direct(self):
        from fixtures import focus

        for error in (True, False):

            def observe(payload, key, **kwargs):
                if error:
                    raise transport.ModelUnavailable()
                incoming = json.loads(payload["input"][0]["content"][0]["text"])
                return stream(
                    dict(
                        comparison=dict(basis="overview", targets=[]),
                        requests=[],
                        decisions=focus.verdict(incoming["evidence"], "a001"),
                    )
                )

            with patch.object(focus, "respond", side_effect=observe) as posted:
                result = run()
            self.assertEqual(posted.call_count, 1)
            self.assertEqual(result["turns"], 1)
            self.assertFalse(result["verifiedRoundTrip"] or result["verifiedComparison"])
            self.assertEqual(result["detailRequests"], 0)
            if error:
                self.assertIn("unavailable", result["status"])

    def test_final_provider_posts_for_first_review_reassessment_and_detail(self):
        """Capture after HTTP serialization without opening any provider socket."""
        from contextlib import nullcontext
        from types import SimpleNamespace
        from backend import reviewer
        from fixtures import focus

        seen = []

        def capture(method, path, body, headers):
            payload = json.loads(body)
            text = json.loads(payload["input"][0]["content"][0]["text"])
            images = len(payload["input"][0]["content"]) - 1
            seen.append((method, path, payload["model"], payload["reasoning"]["effort"],
                         text["instruction"], images, payload["max_output_tokens"]))
            response.read.return_value = focus.respond(payload, "offline", guard=nullcontext)

        with patch.object(transport.http.client, "HTTPSConnection") as connect, \
                patch.object(reviewer, "os", SimpleNamespace(environ={"OPENAI_API_KEY": "offline"})):
            connection = connect.return_value
            connection.request.side_effect = capture
            response = connection.getresponse.return_value
            response.status = 200
            response.headers.get_content_type.return_value = "text/event-stream"
            media = self.pair[0]
            job = prior(media)
            job.work.update(todo=list(ids))
            job.next_batch()
            for i in range(3):
                if i == 1:
                    job.action(dict(action="reassess", instruction=PREFERENCE))
                if i < 2:
                    data = {}
                params = stage(job, media, data)
                job.finish(reviewer.review(**params), params)
                job.sync(i + 1)
            self.assertEqual(job.view["status"], "complete")
            self.assertTrue(job.decisions["a002"]["pick"])
            self.assertEqual(connect.call_count, 3)
            for call in connect.call_args_list:
                self.assertEqual(call.args, ("api.openai.com",))
        self.assertEqual(seen, [
            ("POST", "/v1/responses", "gpt-6-luna", "medium", preference, images, 8192)
            for preference, images in [("", 2), (PREFERENCE, 2), (PREFERENCE, 4)]
        ])
