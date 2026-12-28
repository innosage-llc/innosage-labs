"""Offline controls for explicit Luna High classification and channel-safe reports."""
from copy import deepcopy
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

from engine import Ledger, check_config, initial, prepare, row, settle, take
from native_review import LUNA_SCHEMA, Native, codex_review, command
from sample import START, Fixture, config, post
from sources import Stop

PLACE = "slack:TDEMO:CDEMO"


def channel_config():
    return check_config(dict(config(), allow_api=False, allow_selection=False,
        allow_native_review=True, native_review_model="luna_high",
        receipt=dict(place=PLACE, approved_channel=PLACE, automation="synthetic", app="agent")))


class LunaHigh(unittest.TestCase):
    def setUp(self):
        self.c = channel_config()
        self.now = START
        self.s = initial(self.c, START)
        self.api = Fixture()
        self.saved = []
        self.sent = []
        self.review = Mock(return_value=('{"kind":"rollout"}', (10187, 0, 27)))

    def save(self):
        self.saved.append(deepcopy(self.s))

    def adapter(self):
        return Native(Ledger(self.c, self.s, self.save, self.now), self.review)

    def check(self):
        return prepare(self.c, self.s, self.save, self.now, self.api, self.adapter(), native=True)

    def deliver_fixture(self):
        # Simulation only; actual CLI explicitly rejects manual channel settlement.
        text = take(self.s, self.save, self.now, self.c)
        self.sent.append(text)
        settle(self.s, self.save, self.s["pending"]["key"], True, delivery_ms=1000)
        self.now += 900
        return text

    def baseline(self):
        self.assertEqual(self.check()["status"], "unrelated")
        self.deliver_fixture()

    def signal(self, text="Quota reset is live", who="demo_alpha", seconds=None):
        t = self.now - START - 100 if seconds is None else seconds
        p = post(who, text, t)
        self.api.posts[who].insert(0, p)
        self.api.replies = [post("reader_a", "Does this include teams?", t+20)]
        return p

    def test_model_and_effort_explicit_schema_no_fallback(self):
        with tempfile.TemporaryDirectory() as tmp:
            args = command(Path(tmp)/"schema.json", "luna_high")
        self.assertEqual(args[2:4], ["--model", "gpt-6-luna"])
        self.assertIn("model_reasoning_effort=high", args)
        self.assertNotIn("gpt-6.3-astra", args)
        for flag in ("--ignore-user-config","--strict-config","--ephemeral","read-only",
                     "web_search=disabled","shell_tool","plugins","apps","memories"):
            self.assertIn(flag,args)
        with self.assertRaises(Stop):
            command(Path("fake"), "unreviewed")
        events = [{"type":"thread.started"},{"type":"turn.started"},
            {"type":"item.completed","item":{"type":"agent_message","text":'{"kind":"hint"}'}},
            {"type":"turn.completed","usage":{"input_tokens":20,"cached_input_tokens":1,"output_tokens":3}}]
        def fake(cmd,cwd,env,prompt,timeout):
            self.assertEqual(cmd[3],"gpt-6-luna")
            self.assertIn("model_reasoning_effort=high",cmd)
            schema = json.loads(Path(cmd[cmd.index("--output-schema")+1]).read_text())
            self.assertEqual(schema,LUNA_SCHEMA)
            self.assertLessEqual(set(env),{"HOME","PATH","CODEX_HOME","LANG"})
            yield from events
        with patch("native_review.subprocess.run",return_value=Mock(returncode=0,stdout=b"Logged in using ChatGPT")):
            with patch("native_review.exchange",side_effect=fake):
                self.assertEqual(codex_review(b"synthetic","luna_high")[1],(20,1,3))

    def test_quiet_zero_models_verified_signal_luna_only_and_channel_identity(self):
        self.baseline()
        self.assertEqual(self.check()["status"],"unchanged")
        self.deliver_fixture()
        self.review.assert_not_called()
        p = self.signal()
        self.assertEqual(self.check()["status"],"update")
        arg = self.review.call_args.args[0]
        packet = json.loads(arg.split(b"\n",1)[1])
        self.assertEqual(set(packet),{"topic","author"})
        self.assertEqual(packet["author"]["id"],p.id)
        self.assertNotIn(b"reader_a",arg)
        self.assertNotIn(PLACE.encode(),arg)
        current = row(self.s,self.now)
        self.assertEqual(current["native_review_model"],"luna_high")
        self.assertEqual(current["spent"]["calls"],1)
        self.assertEqual(current["spent"]["astra"],0)
        self.assertEqual(current["usage"],[10187,0,27])
        key = self.s["pending"]["key"]
        text = self.deliver_fixture()
        self.assertIn(p.link,text)
        self.assertIn("作者称已开始",text)
        self.assertNotIn("采用这条回复吗",text)
        self.assertTrue(text.endswith(f"[X-monitor slot={(self.now-900)//900} key={key}]"))

    def test_per_slot_budget_and_both_accounts(self):
        self.baseline()
        a = self.signal(seconds=710)
        b = self.signal(who="demo_beta",seconds=720)
        self.assertEqual(self.check()["status"],"deferred")
        self.review.assert_called_once()
        text = self.deliver_fixture()
        self.assertIn(a.link,text)
        self.assertIn(b.link,text)
        self.assertEqual(len(self.s["deferred"]),1)
        self.assertEqual(self.check()["status"],"update")
        self.assertEqual(self.review.call_count,2)
        self.deliver_fixture()
        self.assertFalse(self.s["deferred"])

    def test_deferred_signal_after_budget_rechecks_evidence(self):
        self.baseline()
        p = self.signal()
        self.c["per_day"]["input"] = 0
        self.assertEqual(self.check()["status"],"deferred")
        self.deliver_fixture()
        self.review.assert_not_called()
        self.assertIn(p.link,self.s["deferred"])
        self.c["per_day"]["input"] = 64000
        self.api.posts["demo_alpha"][0] = post("demo_alpha","Altered reset",self.now-START-100-900)
        with self.assertRaises(Stop):
            self.check()
        self.review.assert_not_called()

    def test_schema_invalid_and_unmetered_failure_hold(self):
        self.baseline()
        packet = dict(topic="Studio",author={"id":"fixture","text":"quota"},direct=[])
        for body in ('{"kind":"hint","extra":1}','{"kind":"hint","kind":"rollout"}',
                     '{"kind":"fabricated"}','{"kind":null}'):
            with self.subTest(body=body):
                state = initial(self.c,START)
                a = Native(Ledger(self.c,state,lambda:None,self.now),
                           lambda payload:(body,(1000,0,30)))
                with self.assertRaises(Stop):
                    a.call("astra",packet)
        self.review.return_value=('{"kind":"hint"}',(20,False,2))
        with self.assertRaisesRegex(Stop,"missing_usage"):
            self.adapter().call("astra",packet)
        self.assertTrue(row(self.s,self.now)["review_blocked"])
        self.assertFalse(self.adapter().available())

    def test_no_unsupported_rollout_or_safety_downgrade(self):
        self.baseline()
        self.signal("Maybe quota reset tomorrow?")
        self.assertEqual(self.check()["status"],"ambiguous")
        self.assertIn("待核实",self.deliver_fixture())
        old = self.review.call_count
        self.signal()
        with patch.object(self.api,"embed",side_effect=Stop("source_conflict")):
            with self.assertRaisesRegex(Stop,"source_conflict"):
                self.check()
        self.assertEqual(self.review.call_count,old)

    def test_bound_channel_config_denies_legacy_review_and_bad_bindings(self):
        bad = [
            dict(native_review_model="astra_low"),dict(native_review_model="unknown"),
            dict(allow_api=True),dict(allow_selection=True),dict(accounts=[self.c["accounts"][0]]),
            dict(receipt=dict(self.c["receipt"],approved_channel="slack:TDEMO:COTHER")),
            dict(receipt=dict(self.c["receipt"],place="slack:TDEMO:GDEMO",approved_channel="slack:TDEMO:GDEMO")),
            dict(receipt=dict(self.c["receipt"],app="")),dict(receipt=None),
        ]
        for delta in bad:
            with self.subTest(delta=delta),self.assertRaises(Stop):
                check_config(dict(self.c,**delta))
        c = config()
        self.assertEqual(c["native_review_model"],"astra_low")
        self.assertEqual(command(Path("synthetic"))[3],"gpt-6.3-astra")

    def test_synthetic_luna_replay_and_measurement_counts_not_prices(self):
        import study
        full = study.replay(None,True,"luna_high")
        short = study.replay(300,True,"luna_high")
        for result in (full,short):
            self.assertEqual(result["metering"],"synthetic_fixture_only")
            self.assertEqual(result["delivered"],96)
            self.assertEqual(result["astra_attempts"],0)
        self.assertEqual((full["reviewed"],full["luna_high_attempts"],full["queued"]),(4,4,0))
        self.assertEqual((short["reviewed"],short["luna_high_attempts"],short["queued"]),(0,0,4))
        entry=dict(zip(study.HEADER,("0","200","100","10","0","700","0","1","2","3")))
        record=row(self.s,START)
        record["native_review_model"]="luna_high"
        record["spent"]["calls"]=1
        record["metered"]=1
        record["usage"]=[1000,0,30]
        aggregate=study.aggregate([entry],{"0":record})
        self.assertEqual(aggregate["false_alerts"],{"observed":1,"sum":2})
        self.assertEqual(aggregate["duplicate_deliveries"],{"observed":1,"sum":3})
        self.assertEqual(aggregate["script_luna_high_attempts"],1)
        self.assertEqual(aggregate["script_astra_attempts"],0)
        self.assertIsNone(aggregate["full_day_usage"])
        old=study.aggregate([{k:v for k,v in entry.items() if k in study.LEGACY_HEADER}])
        self.assertEqual(old["duplicate_deliveries"],{"observed":0,"sum":None})

    def test_channel_human_messages_need_not_have_app_attribute(self):
        from test_channel_receipt import ChannelReceipts, page, msg
        t = ChannelReceipts()
        t.setUp()
        human = msg(10300,"ordinary human")
        human.pop("app")
        human.pop("author")
        self.assertEqual(t.run_pages(page(t.older,human,t.m)),10459)
