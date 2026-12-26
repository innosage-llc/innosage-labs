"""Controls for source attribution and spatial detail across multiple batches."""

from io import BytesIO
from math import ceil, floor
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from PIL import Image

from backend.jobs import Job
from backend.review_support import transport
from fixtures.focus import prior
from fixtures.moonrise import centers, make, rows
from fixtures.trial import Evidence
from tests.test_moonrise import direct, plan, stage, start


class Details(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        root = Path(tmp.name)
        make(root)
        cls.pair = [Evidence(root / str(i), rows) for i in (0, 1)]

    def exercise(self, media, request, change=None, *, accepted=False):
        job, batch, parts = start(media)
        before = job.report()
        job.finish(request, batch)
        follow = stage(job, media, parts)
        if change:
            change(follow["evidence"])
        self.assertEqual(job.supports_followup(follow), accepted)
        if accepted:
            answer = direct(follow, "a002" if media is self.pair[0] else "a001")
            job.finish(dict(answer, comparison=request["comparison"]), follow)
            self.assertEqual(job.view["status"], "complete")
        else:
            self.assertEqual(job.view["status"], "partial")
            self.assertEqual(job.report()["evidenceMap"], before["evidenceMap"])
            self.assertEqual(job.view["decisions"], before["decisions"])

    def test_preview_enlargement_is_not_detail(self):
        for bounds in ("fractional", "integral", "interior", "truncate"):
            with self.subTest(bounds=bounds):
                self.enlargement(bounds)

    def enlargement(self, bounds):
        crop = [.22, .10 if bounds == "fractional" else .12, .56, .62]
        request = plan(crop)
        for target in request["comparison"]["targets"]:
            target["region"] = [.30, .17, .42, .48]

        def enlarge(items):
            for index in indexes:
                out = BytesIO()
                with Image.open(BytesIO(items[index]["data"][0])) as source, \
                     Image.open(BytesIO(items[index+2]["data"][0])) as detail:
                    x, y, w, h = crop
                    box = (x*source.width, y*source.height, (x+w)*source.width, (y+h)*source.height)
                    if bounds != "fractional":
                        # The native encoder uses CGRect.integral. Other clients
                        # may truncate coordinates or take only whole pixels.
                        lo = ceil if bounds == "interior" else floor
                        hi = ceil if bounds == "integral" else floor
                        source = source.crop((lo(box[0]), lo(box[1]), hi(box[2]), hi(box[3])))
                        box = None
                    source.resize(detail.size, sampling, box).save(out, "JPEG", quality=86)
                items[index+2]["data"] = [out.getvalue()]

        for media in self.pair:
            if bounds in ("fractional", "integral"):
                self.exercise(media, request, accepted=True)
            for sampling, indexes in ((Image.Resampling.NEAREST, [0, 1]), (Image.Resampling.BICUBIC, [1])):
                with self.subTest(order=media.root.name, sampling=sampling):
                    self.exercise(media, request, enlarge)

    def test_registration_distinguishes_offset_but_not_identical_fields(self):
        def swap(items):
            items[2]["data"], items[3]["data"] = items[3]["data"], items[2]["data"]

        for media in self.pair:
            for shift in (0, 3/320):
                request = plan()
                for i, (cx, cy) in enumerate(centers):
                    x, y = cx/2560, cy/1920
                    request["requests"][i]["crop"] = [x-.25+i*shift, y-.25, .5, .5]
                    request["comparison"]["targets"][i]["region"] = [x-.12+.01*i, y-.14, .24, .28]
                # Identical framing has no lower-resolution cue linking either detail to a source.
                with self.subTest(order=media.root.name, shift=shift, swapped=False):
                    self.exercise(media, request, accepted=bool(shift))
                with self.subTest(order=media.root.name, shift=shift, swapped=True):
                    self.exercise(media, request, swap)

    def test_genuine_fine_subject_keeps_native_sampling(self):
        for media in self.pair:
            request = plan()
            for target, (cx, cy) in zip(request["comparison"]["targets"], centers):
                target["region"] = [cx/2560-.075, cy/1920-.08, .15, .16]
            with self.subTest(order=media.root.name):
                self.exercise(media, request, accepted=True)

    def test_later_gap_does_not_misreport_an_accepted_earlier_batch(self):
        items = [dict(rows[0], id=f"a{i:03}") for i in range(1, 12)]
        media = Evidence(self.pair[0].root, items)
        body = dict(id="8ae3b9e7-a419-4555-b82e-76055d3628ba", audio=False,
                    assets=[{k:v for k,v in a.items() if k not in ("file", "motion")} for a in items])
        job = Job.new(body, "live", "OpenAI", 0)

        def commit(pick):
            params = stage(job, media, {})
            job.finish(dict(direct(params, pick), comparison=dict(basis="overview", targets=[])), params)
            job.sync(1)

        commit("a001")
        commit("a011")
        job.action(dict(action="lock", asset="a011"))
        job.sync(2)
        job.action(dict(action="reassess", instruction="Reconsider the framing."))
        commit("a002")
        previous = job.report()
        params = stage(job, media, {})
        job.finish(dict(direct(params, None), decisions=[],
                        comparison=dict(basis="insufficient", targets=[])), params)
        job.sync(3)
        self.assertEqual(job.view["status"], "partial")
        self.assertTrue(job.decisions["a002"]["pick"])
        self.assertTrue(job.decisions["a011"]["locked"])
        self.assertEqual(job.report()["evidenceMap"], previous["evidenceMap"])
        self.assertNotIn("Earlier choices and locks are unchanged", job.view["message"])
        self.assertIn("batch", job.view["message"])
        self.assertEqual((job.report()["model"], job.report()["effort"]), ("gpt-6-luna", "medium"))

    def test_mixed_and_legacy_turns_get_no_single_model_label(self):
        for legacy in (True, False):
            job = prior(self.pair[0])
            self.assertEqual(job.report()["model"], "gpt-6-luna")
            if legacy:
                del job.view["model"], job.view["effort"]
            with patch.object(transport, "MODEL", transport.MODEL if legacy else "new-model"):
                job.action(dict(action="reassess", instruction="Favor the wider view."))
                stage(job, self.pair[0], {})
            self.assertNotIn("model", job.report())
            self.assertNotIn("effort", job.report())
