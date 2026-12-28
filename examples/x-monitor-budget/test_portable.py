"""Only synthetic pages, callbacks and private temporary ledgers."""
from copy import deepcopy
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

from decisions import compact
from engine import initial, prepare, row, settle, slot, take
from native_review import Native
from portable import baseline, initialize, portable_config, run
from sample import START, Fixture, config, post
from sources import Stop


def cfg():
    return portable_config(dict(config(), allow_api=False, allow_selection=False,
                                allow_native_review=True, native_review_model="luna_high"))


class Portable(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        self.folder = self.root / "outcomes"
        self.c = cfg()
        self.api = Fixture()
        self.review = Mock(return_value=('{"kind":"rollout"}', (10187, 0, 27)))
        initialize(self.c, self.folder, START, fresh=True)

    def state(self):
        return json.loads((self.folder / "state.json").read_text())

    def snapshot(self):
        return (self.folder / "state.json").read_bytes()

    def signal(self, sec=800, text="Quota reset is live"):
        p = post("demo_alpha", text, sec)
        self.api.posts["demo_alpha"].insert(0, p)
        self.api.replies = [post("reader_a", "Does this include teams?", sec + 20)]
        return p

    def first(self):
        return run(self.c, self.folder, START, api=self.api)

    def check(self, now=START+900, **kwargs):
        return run(self.c, self.folder, now, api=self.api, **kwargs)

    def classified(self, now=START+900):
        return self.check(now, reviewer="callback", review_invoke=self.review)

    def stop(self, reason, call):
        with self.assertRaises(Stop) as err:
            call()
        self.assertEqual(err.exception.reason, reason)

    def test_cli_demo_and_manual_initialization(self):
        src = Path(__file__).with_name("portable.py")
        result = subprocess.run([sys.executable, "-B", str(src), "demo"],
                                check=True, capture_output=True, text=True)
        d = json.loads(result.stdout)
        self.assertTrue(d["synthetic_only"])
        self.assertEqual(d["reset"]["report"]["events"][0]["kind"], "rollout")
        self.assertEqual(d["repeat"], "already_committed")
        self.assertEqual(d["mock_review_calls"], 1)
        self.assertEqual(d["external_delivery"], "not_requested")
        settings = self.root / "config.json"
        settings.write_text(compact(self.c))
        new = self.root / "cli"
        cmd = [sys.executable, "-B", str(src), "--config", str(settings), "--state", str(new)]
        result = subprocess.run(cmd + ["init", "--fresh"], check=True, capture_output=True, text=True)
        self.assertEqual(json.loads(result.stdout)["status"], "initialized")
        self.assertTrue((new/"state.json").exists())
        self.assertEqual((new/"check.lock").stat().st_mode & 0o777, 0o600)
        result = subprocess.run(cmd + ["init", "--fresh"], capture_output=True, text=True)
        self.assertNotEqual(result.returncode, 0)

    def test_two_independent_reopens_reset_evidence_and_same_slot_no_duplicate(self):
        first = self.first()
        self.assertEqual(first["status"], "committed")
        self.assertEqual(first["outcome"]["report"]["status"], "unrelated")
        p = self.signal()
        second = self.classified()
        outcome = second["outcome"]
        self.assertEqual(outcome["report"]["events"][0]["kind"], "rollout")
        self.assertEqual(outcome["report"]["events"][0]["url"], p.link)
        self.assertEqual(outcome["evidence"][0]["text"], p.text)
        self.assertEqual(outcome["evidence"][0]["text_sha256"], hashlib.sha256(p.text.encode()).hexdigest())
        self.assertEqual(outcome["review_adapter"], "structured_callback")
        self.assertEqual(outcome["delivery"], {"local_outbox": "committed", "external": "not_requested"})
        packet = json.loads(self.review.call_args.args[0].split(b"\n",1)[1])
        self.assertEqual(set(packet), {"topic", "author"})
        self.assertEqual(packet["author"]["id"], p.id)
        self.assertEqual(len(self.api.reads)>0, True)
        state = self.state()
        self.assertIsNone(state["pending"])
        self.assertEqual(row(state, START+900)["status"], "outcome_committed")
        self.assertEqual(row(state, START+900)["usage"], [10187, 0, 27])
        self.assertEqual(row(state, START+900)["spent"]["calls"], 1)
        self.assertEqual(row(state, START+900)["spent"]["astra"], 0)
        from study import aggregate
        from engine import day
        counts = aggregate([], state["days"][day(START)])
        self.assertEqual(counts["script_luna_high_attempts"], 0)
        self.assertEqual(counts["script_structured_callback_attempts"], 1)
        self.assertEqual(counts["script_local_outcomes"], 2)
        self.assertEqual(counts["script_delivered"], 0)
        self.assertEqual(hashlib.sha256(Path(second["result"]).read_bytes()).hexdigest(),
                         state["last_outcome"]["sha256"])
        reads = len(self.api.reads); raw = self.snapshot()
        duplicate = self.classified(START+901)
        self.assertEqual(duplicate["status"], "already_committed")
        self.assertNotIn("outcome", duplicate)
        self.assertEqual(duplicate["result"], second["result"])
        self.assertEqual(len(self.api.reads), reads)
        self.review.assert_called_once()
        self.assertEqual(self.snapshot(), raw)

    def test_deferred_default_never_uses_provider_and_reverify_later(self):
        self.first()
        p = self.signal()
        with patch("native_review.codex_review", side_effect=AssertionError("real model forbidden")):
            first = self.check()
        self.assertEqual(first["outcome"]["report"]["status"], "deferred")
        self.assertEqual(first["outcome"]["review_adapter"], "deferred_only")
        self.assertEqual(first["outcome"]["evidence"][0]["url"], p.link)
        self.assertIn(p.link, self.state()["deferred"])
        self.assertEqual(row(self.state(), START+900)["spent"]["calls"], 0)
        second = self.classified(START+1800)
        self.assertEqual(second["outcome"]["evidence"][0]["kind"], "rollout")
        self.assertEqual(second["outcome"]["evidence"][0]["url"], p.link)
        self.assertNotIn(p.link, self.state()["deferred"])

    def test_restart_before_publish_preserves_ready_outcome(self):
        self.first(); self.signal()
        before = self.state()["windows"]
        with patch("portable._persist", side_effect=Stop("simulated_interrupt")):
            self.stop("simulated_interrupt", self.classified)
        pending = self.state()["pending"]
        self.assertEqual(self.state()["windows"], before)
        self.assertIsNotNone(pending["evidence"])
        reads = len(self.api.reads)
        recovered = self.classified(START+1800)
        self.assertEqual(recovered["outcome"]["as_of"], START+900)
        self.assertEqual(recovered["outcome"]["key"], pending["key"])
        self.assertEqual(len(self.api.reads), reads)
        self.review.assert_called_once()
        self.assertIsNone(self.state()["pending"])

    def test_restart_after_durable_receipt_reconciles_exact_same_bytes(self):
        self.first(); self.signal()
        with patch("portable.commit_portable_outcome", side_effect=Stop("simulated_interrupt")):
            self.stop("simulated_interrupt", self.classified)
        state = self.state(); p = state["pending"]
        path = self.folder / "outbox" / f"{slot(p['at'])}.json"
        raw = path.read_bytes(); reads = len(self.api.reads)
        result = self.classified(START+901)
        self.assertEqual(Path(result["result"]).read_bytes(), raw)
        self.assertEqual(result["outcome"]["key"], p["key"])
        self.assertEqual(len(self.api.reads), reads)
        self.review.assert_called_once()

    def test_conflicting_or_symlink_receipt_holds_without_advancing(self):
        self.first(); self.signal()
        with patch("portable._persist", side_effect=Stop("simulated_interrupt")):
            self.stop("simulated_interrupt", self.classified)
        before = self.snapshot(); p = self.state()["pending"]
        path = self.folder / "outbox" / f"{slot(p['at'])}.json"
        path.write_bytes(b"{"); path.chmod(0o600)
        reads = len(self.api.reads)
        self.stop("outcome_conflict", lambda: self.classified(START+901))
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(path.read_bytes(), b"{")
        path.unlink()
        other = self.root / "other"; other.write_text("not a receipt"); other.chmod(0o600)
        path.symlink_to(other)
        self.stop("outcome_conflict", lambda: self.classified(START+901))
        self.assertTrue(path.is_symlink())
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(len(self.api.reads), reads)

    def test_lost_committed_receipt_blocks_next_slot(self):
        result = self.first(); before = self.snapshot()
        Path(result["result"]).unlink()
        reads = len(self.api.reads)
        self.stop("missing_or_invalid_outcome", self.check)
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(len(self.api.reads), reads)

    def test_imported_baseline_marker_cannot_hide_lost_portable_receipt(self):
        self.first()
        state = self.state()
        state["last_outcome"] = None
        p = self.folder/"state.json"; p.write_text(compact(state)); p.chmod(0o600)
        self.stop("missing_outcome", self.check)

    def test_configuration_drift_during_prepare_does_not_publish(self):
        self.first(); self.signal()
        changed = deepcopy(self.c)
        changed["per_day"]["requests"] -= 1
        self.stop("outcome_config_changed", lambda: self.check(
            reviewer="callback", review_invoke=self.review, verify_settings=lambda: changed))
        state = self.state()
        self.assertIsNotNone(state["pending"])
        self.assertFalse((self.folder/"outbox"/f"{slot(START+900)}.json").exists())
        reads = len(self.api.reads)
        self.stop("revalidation_required", lambda: run(changed, self.folder, START+901, api=self.api))
        recovered = self.classified(START+901)
        self.assertEqual(recovered["status"], "committed")
        self.assertEqual(len(self.api.reads), reads)

    def test_failed_source_and_invalid_meter_never_fake_quiet(self):
        self.first(); self.signal(); before = self.state()["last"]
        bad = Mock(side_effect=Stop("source_conflict"))
        with patch.object(self.api, "timeline", bad):
            self.stop("source_conflict", self.classified)
        self.review.assert_not_called()
        self.assertEqual(self.state()["last"], before)
        self.assertFalse((self.folder/"outbox"/f"{slot(START+900)}.json").exists())
        self.review.return_value = ('{"kind":"rollout"}', None)
        self.stop("missing_usage", self.classified)
        state = self.state()
        self.assertEqual(state["last"], before)
        self.assertTrue(row(state, START+900)["review_blocked"])
        self.assertEqual(row(state, START+900)["spent"]["calls"], 1)
        self.assertFalse((self.folder/"outbox"/f"{slot(START+900)}.json").exists())

    def test_adapter_cannot_change_after_failed_attempt_in_same_slot(self):
        self.first(); self.signal()
        with patch.object(self.api, "timeline", side_effect=Stop("source_conflict")):
            self.stop("source_conflict", self.check)
        self.stop("review_adapter_changed", self.classified)
        self.review.assert_not_called()
        self.assertIsNone(self.state()["pending"])

    def test_oversize_candidate_remains_explicit_without_unbounded_text(self):
        self.first()
        p = self.signal(text="Quota reset candidate " + "a" * 1400)
        result = self.classified()
        evidence = result["outcome"]["evidence"][0]
        self.assertEqual(evidence["kind"], "deferred")
        self.assertTrue(evidence["oversize"])
        self.assertIsNone(evidence["text"])
        self.assertEqual(evidence["text_sha256"], hashlib.sha256(p.text.encode()).hexdigest())
        self.review.assert_not_called()

    def test_legacy_commands_cannot_mutate_portable_state(self):
        s = self.state()
        self.stop("outcome_mode_changed", lambda: take(s, lambda: None, START, self.c))
        self.stop("outcome_mode_changed", lambda: settle(s, lambda: None, "x", True))
        self.stop("outcome_mode_changed", lambda: prepare(self.c, s, lambda: None, START, self.api))
        config_path = self.root/"settings.json"; config_path.write_text(compact(self.c))
        before = self.snapshot()
        result = subprocess.run([sys.executable, "-B", str(Path(__file__).with_name("monitor.py")),
                                 "--state", str(self.folder), "--config", str(config_path), "status"],
                                capture_output=True, text=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.snapshot(), before)

    def make_legacy(self):
        s = initial(self.c, START)
        native = Native(__import__("engine").Ledger(self.c, s, lambda: None, START), self.review)
        prepare(self.c, s, lambda: None, START, self.api, native, native=True)
        take(s, lambda: None, START, self.c)
        settle(s, lambda: None, s["pending"]["key"], True)
        return s

    def test_exact_acknowledged_legacy_import_preserves_all_fields_and_no_replay(self):
        prior = self.make_legacy()
        snapshot = self.root / "prior.json"; snapshot.write_text(compact(prior)); snapshot.chmod(0o600)
        new = self.root / "imported"
        raw = snapshot.read_bytes(); sha = hashlib.sha256(raw).hexdigest()
        initialize(self.c, new, START, snapshot=snapshot, snapshot_sha=sha)
        imported = json.loads((new/"state.json").read_text())
        for key, value in prior.items():
            self.assertEqual(imported[key], value)
        reads = len(self.api.reads)
        result = run(self.c, new, START+1, api=self.api)
        self.assertEqual(result["status"], "baseline_already_acknowledged")
        self.assertEqual(len(self.api.reads), reads)
        self.assertEqual(snapshot.read_bytes(), raw)
        p = self.signal()
        newer = run(self.c, new, START+900, api=self.api, reviewer="callback", review_invoke=self.review)
        self.assertEqual(newer["outcome"]["evidence"][0]["url"], p.link)
        self.assertEqual(len(list((new/"outbox").glob("*.json"))), 1)

    def test_import_accepts_acknowledged_windows_at_plus_30_and_90_seconds(self):
        for skew in (30, 90):
            with self.subTest(skew=skew):
                self.api = Fixture()
                future = post("demo_alpha", "Studio color study", skew)
                self.api.posts["demo_alpha"].insert(0, future)
                # Use the real bounded source scan and delivered legacy
                # protocol, not a hand-constructed positive snapshot.
                prior = self.make_legacy()
                window = prior["windows"]["demo_alpha"]
                self.assertEqual(window["at"], START)
                self.assertEqual(window["latest"], future.id)
                self.assertIn(future.id, window["seen"])
                snapshot = self.root / f"prior-{skew}.json"
                raw = compact(prior).encode(); snapshot.write_bytes(raw)
                snapshot.chmod(0o600)
                folder = self.root / f"imported-{skew}"
                initialize(self.c, folder, START, snapshot=snapshot,
                           snapshot_sha=hashlib.sha256(raw).hexdigest())
                imported = json.loads((folder / "state.json").read_text())
                self.assertEqual({key: imported[key] for key in prior}, prior)
                reads = len(self.api.reads)
                result = run(self.c, folder, START+1, api=self.api)
                self.assertEqual(result["status"], "baseline_already_acknowledged")
                self.assertEqual(len(self.api.reads), reads)
                self.assertEqual(snapshot.read_bytes(), raw)
                p = self.signal()
                next_result = run(self.c, folder, START+900, api=self.api,
                                  reviewer="callback", review_invoke=self.review)
                self.assertEqual([e["url"] for e in next_result["outcome"]["evidence"]],
                                 [p.link])

    def test_import_rejects_window_at_plus_91_seconds(self):
        prior = self.make_legacy()
        future = post("demo_alpha", "Studio color study", 91)
        self.api.posts["demo_alpha"].insert(0, future)
        self.stop("future_post", self.make_legacy)
        window = prior["windows"]["demo_alpha"]
        window["latest"] = future.id
        window["seen"].append(future.id)
        raw = compact(prior).encode()
        snapshot = self.root / "unaccepted.json"
        snapshot.write_bytes(raw); snapshot.chmod(0o600)
        folder = self.root / "unaccepted"
        self.stop("bad_baseline_window", lambda: initialize(
            self.c, folder, START, snapshot=snapshot,
            snapshot_sha=hashlib.sha256(raw).hexdigest()))
        self.assertFalse(folder.exists())
        self.assertEqual(snapshot.read_bytes(), raw)

    def test_explicit_seed_remains_strict_even_with_legacy_skew_tolerance(self):
        prior = self.make_legacy()
        latest = {h: f"https://x.com/{h}/status/{w['latest']}"
                  for h, w in prior["windows"].items()}
        latest["demo_alpha"] = post("demo_alpha", "Studio color study", 30).link
        seed = {"latest": latest, "at": START, "handled": prior["asked"]}
        path = self.root / "future-seed.json"
        path.write_text(compact(seed))
        folder = self.root / "future-seed"
        self.stop("seed_date", lambda: initialize(
            self.c, folder, START, acknowledged=path))
        self.assertFalse(folder.exists())

    def test_import_digest_pending_scope_and_explicit_seed(self):
        prior = self.make_legacy()
        raw = compact(prior).encode(); sha = hashlib.sha256(raw).hexdigest()
        self.stop("baseline_digest", lambda: baseline(self.c, START, raw, "0"*64))
        changed = deepcopy(prior); changed["pending"] = {"claimed": True}
        pending = compact(changed).encode()
        self.stop("bad_baseline", lambda: baseline(self.c, START, pending, hashlib.sha256(pending).hexdigest()))
        self.stop("bad_baseline", lambda: baseline(dict(self.c, accounts=self.c["accounts"][:1]), START, raw, sha))
        seed = {"latest": {h: f"https://x.com/{h}/status/{w['latest']}" for h,w in prior["windows"].items()},
                "at": START, "handled": prior["asked"]}
        path = self.root/"seed.json"; path.write_text(compact(seed))
        new = self.root/"seeded"
        initialize(self.c, new, START, acknowledged=path)
        reads = len(self.api.reads)
        self.assertEqual(run(self.c, new, START+1, api=self.api)["status"], "baseline_already_acknowledged")
        self.assertEqual(len(self.api.reads), reads)

    def test_reject_external_binding_or_no_explicit_bootstrap(self):
        external = dict(self.c, receipt={"automation":"test", "app":"test",
                                        "place":"slack:TDEMO:DDEMO"})
        self.stop("bad_portable_config", lambda: portable_config(external))
        new = self.root/"other"
        self.stop("choose_baseline", lambda: initialize(self.c, new, START))
        self.assertFalse(new.exists())


if __name__ == "__main__":
    unittest.main()
