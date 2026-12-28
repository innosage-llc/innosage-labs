"""Offline channel receipt controls; no real Slack or model calls."""
from copy import deepcopy
from contextlib import nullcontext, redirect_stderr
import io
import unittest
from unittest.mock import Mock, patch

import monitor
from decisions import compact
from engine import fingerprint, slot
from sources import Stop

T = 1800000000
PLACE = "slack:TDEMO:CDEMO"
DEST = dict(place=PLACE, approved_channel=PLACE, automation="test", app="demo")
KEY = "a" * 24
LINK = "https://x.com/demo/status/123456789012345678"
MARKER = f"[X-monitor slot={slot(T)} key={KEY}]"
TEXT = "**verified**\n" + LINK + "\n" + MARKER


def msg(offset=10459, text=TEXT, **extra):
    at = T * 1000 + offset
    stamp = f"{at//1000}.{at%1000:03}002"
    return dict(dict(ref=f"{PLACE}::{stamp}", app=True, author="demo",
                     at=at, text=text), **extra)


def page(*rows, **extra):
    return dict(result=dict(dict(target={"ref": PLACE}, messages=list(rows)), **extra))


class ChannelReceipts(unittest.TestCase):
    def setUp(self):
        self.p = dict(at=T, key=KEY, claimed=True, claimed_at=T,
                      binding=fingerprint(compact(DEST)), message=TEXT,
                      report=dict(latest=[LINK], events=[], status="unchanged"))
        self.h = dict(result=dict(runs=[dict(automationId="test", scheduledFor=T*1000,
                        status="completed", trigger="scheduled",
                        outputSnapshot=dict(content=TEXT, capturedAt=(T+10)*1000,
                                            truncated=False))]))
        self.saved = []
        self.older = msg(-1000, "prior", author="member", app=False)
        self.m = msg()

    def run_pages(self, *pages, dest=None, history=None):
        cb = Mock(side_effect=pages)
        try:
            return monitor.channel_confirmed(
                dest or DEST, self.p, history or self.h, cb, T+1800,
                lambda: self.saved.append(deepcopy(self.p)))
        finally:
            self.read = cb

    def test_success_ignores_other_messages_and_normalizes_links(self):
        other = msg(10400, "unrelated same-app text")
        wrapped = msg(text=TEXT.replace(LINK, "<"+LINK+">").replace("**", "*"))
        self.assertEqual(self.run_pages(page(self.older, other, wrapped)),10459)
        self.assertEqual(len(self.p["receipt_ids"]),1)
        self.assertEqual(self.read.call_count,1)

    def test_paginated_exact_candidate_then_older_proof(self):
        newest = msg(11000,"unrelated")
        self.assertEqual(self.run_pages(page(self.m, newest), page(self.older)),10459)
        self.assertEqual(self.read.call_args_list[1].args,(self.m["ref"],))
        self.assertEqual(len(self.saved[0]["receipt_ids"]),1)

    def test_partial_then_clean_full_page_persists_positive(self):
        with self.assertRaises(Stop):
            self.run_pages(page(self.m,truncated=True))
        self.assertEqual(len(self.p["receipt_ids"]),1)
        with self.assertRaises(Stop):
            self.run_pages(page(self.older))
        self.assertEqual(self.run_pages(page(self.older,self.m)),10459)

    def test_duplicates_across_pages_and_reopen(self):
        with self.assertRaisesRegex(Stop,"duplicate_receipt"):
            self.run_pages(page(msg(11000)),page(self.older,self.m))
        self.assertTrue(self.p["duplicate"])
        self.assertEqual(len(self.p["receipt_ids"]),2)
        with self.assertRaisesRegex(Stop,"duplicate_receipt"):
            self.run_pages(page(self.older,self.m))

    def test_late_duplicate_in_other_slot_never_explained_by_quiet(self):
        with self.assertRaises(Stop):
            self.run_pages(page(self.older, self.m, msg(901000)))
        self.assertTrue(self.p["duplicate"])
        self.assertTrue(self.p["receipt_conflict"])

    def test_loop_overlap_unknown_rows_and_absent_older_proof(self):
        for pages in ((page(self.m),page(self.m)),
                      (page(self.m),page(msg(11000,"loop"))),
                      (page(self.older,{"text":"malformed"},self.m),),
                      (page(self.m),page(msg(1000,"newer")),page(msg(900,"newer")))):
            with self.subTest(pages=pages), self.assertRaises(Stop):
                self.run_pages(*pages)
        self.assertEqual(len(self.p["receipt_ids"]),1)

    def test_marker_conflict_body_slot_key_actor_thread_or_late(self):
        thread = dict(self.m, ref=f"{PLACE}:{T}.000001:{self.m['ref'].split(':')[-1]}")
        cases = [dict(self.m,text=TEXT.replace("verified","changed")),
                 dict(self.m,text=TEXT.replace(KEY,"b"*24)),
                 dict(self.m,text=TEXT.replace(str(slot(T)),str(slot(T)+1))),
                 dict(self.m,text=TEXT[:-1]),dict(self.m,text=TEXT.rsplit("\n",1)[0]),
                 dict(self.m,app=False), dict(self.m,author="other"),
                 thread,msg(71000),msg(9999)]
        for bad in cases:
            with self.subTest(bad=bad):
                self.p.pop("receipt_conflict",None)
                self.p.pop("receipt_ids",None)
                with self.assertRaises(Stop): self.run_pages(page(self.older,bad))
                self.assertTrue(self.p["receipt_conflict"])

    def test_wrong_destination_actor_and_snapshot_never_ack(self):
        for bad in (dict(self.m,ref=self.m["ref"].replace("TDEMO","TOTHER")),
                    dict(self.m,ref=self.m["ref"].replace("CDEMO","COTHER"))):
            with self.assertRaises(Stop): self.run_pages(page(self.older,bad))
        with self.assertRaises(Stop):
            self.run_pages(page(self.older,self.m,target={"ref":"slack:TOTHER:CDEMO"}))
        run = self.h["result"]["runs"][0]
        for changed in (dict(run,trigger="manual"),dict(run,rerun=True),
                        dict(run,outputSnapshot=None),
                        dict(run,automationId="wrong")):
            with self.assertRaises(Stop):
                self.run_pages(page(self.older,self.m),history={"result":{"runs":[changed]}})
            self.assertEqual(self.read.call_count,0)

    def test_wrong_or_missing_envelope_destination_retains_exact_visible_receipt(self):
        for target in ({"ref":"slack:TOTHER:COTHER"}, None):
            with self.subTest(target=target):
                self.setUp()
                with self.assertRaisesRegex(Stop,"wrong_destination"):
                    self.run_pages(page(self.older,self.m,target=target))
                self.assertEqual(len(self.p["receipt_ids"]),1)
                # A later shorter read cannot forget an attributable marker
                # already seen under an incomplete or wrong envelope.
                with self.assertRaisesRegex(Stop,"receipt_page_incomplete"):
                    self.run_pages(page(self.older))
                with self.assertRaisesRegex(Stop,"duplicate_receipt"):
                    self.run_pages(page(self.older,msg(11000)))
                self.assertTrue(self.p["duplicate"])
                self.assertEqual(len(self.p["receipt_ids"]),2)

    def test_approved_channel_only_and_legacy_dm(self):
        self.assertTrue(monitor.channel_binding(DEST))
        for bad in (dict(DEST,approved_channel=None),dict(DEST,approved_channel="slack:TDEMO:COTHER"),
                    dict(DEST,place="slack:TDEMO:GDEMO",approved_channel="slack:TDEMO:GDEMO"),
                    dict(DEST,place=PLACE+":thread"),dict(DEST,app="")):
            with self.assertRaises(Stop):
                monitor.channel_binding(bad)
        dm=dict(place="slack:TDEMO:DDEMO",automation="test",app="demo")
        self.assertFalse(monitor.channel_binding(dm))
        with self.assertRaises(Stop):
            monitor.channel_binding(dict(dm,approved_channel=dm["place"]))
        with self.assertRaisesRegex(Stop,"destination_changed"):
            self.run_pages(page(self.older,self.m),dest=dict(DEST,app="other"))

    def test_other_valid_report_with_distinct_key_and_slot_ignored(self):
        other = msg(901000, TEXT.replace(KEY,"b"*24).replace(str(slot(T)),str(slot(T)+1)))
        self.assertEqual(self.run_pages(page(self.older,self.m,other)),10459)

    def test_readback_one_slot_uses_bounded_page_arguments(self):
        state={"pending":self.p}
        with patch("monitor.orca_json",side_effect=[self.h,page(self.m),page(self.older)]) as read, \
                patch("monitor.settle") as settle:
            monitor.readback({"receipt":DEST},state,lambda:None,T+900)
            self.assertEqual(read.call_args_list[1].args,(["slack","read",PLACE],))
            self.assertEqual(read.call_args_list[2].args,(["slack","read",PLACE,"--before",self.m["ref"]],))
            self.assertEqual(read.call_args_list[2].kwargs,{"limit":monitor.CHANNEL_LIMIT})
            settle.assert_called_once()

    def test_channel_manual_settlement_cannot_skip_readback(self):
        from sample import config
        cfg = dict(config(), receipt=DEST, allow_api=False, allow_selection=False,
                   allow_native_review=True, native_review_model="luna_high")
        for flag in ("--delivered", "--confirmed-failed"):
            argv = ["monitor.py", "--config", "fixture", "--state", "fixture",
                    "settle", KEY, flag]
            with patch("sys.argv", argv), patch("monitor.read", return_value=cfg), \
                    patch("monitor.locked", return_value=nullcontext(
                        ({"pending":self.p}, lambda:None))), patch("monitor.settle") as settle, \
                    redirect_stderr(io.StringIO()) as err:
                self.assertEqual(monitor.main(), 2)
                self.assertIn("channel_manual_settle_disabled", err.getvalue())
                settle.assert_not_called()
