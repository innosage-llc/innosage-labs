"""Fault-injected coordinator and fixed inbox writer tests; no Docker or network."""
import copy
import fcntl
import hashlib
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from backend import docker_native_deployment as native
from backend.test_docker_native_deployment import plan, readback
from scripts import provider_renewal as renewal
from tests.test_provider_dns import receipt, prepared


def binding(p, prep):
    return {"cohort":"synthetic","slot":"a","planSHA256":native.digest(p),
            "prepareSHA256":native.digest(prep),"namespace":prep["namespace"],
            "relayInstance":"a"*64+"@2026-12-28T01:00:00.000000000Z",
            "controllerInstance":"b"*64+"@2026-12-28T01:00:01.000000000Z",
            "writerInstance":"c"*64+"@2026-12-28T01:00:02.000000000Z",
            "inputVolume":"app-private-slot-a-input"}


class Fake:
    def __init__(self,p,prep,b,mode=None):
        self.plan=p; self.prep=prep; self.binding=b; self.mode=mode
        self.table=readback(p["namespacePolicies"]["relay-a"])
        self.raw=None; self.target=None; self.receipt=None
        self.now=1002.1; self.mono=20.1
        self.writes=0; self.confirms=0
    def wall(self): return self.now
    def monotonic(self): return self.mono
    def step(self,seconds):
        self.now+=seconds; self.mono+=seconds
    def snapshot(self):
        return {"binding":copy.deepcopy(self.binding),"prepared":self.prep,
                "table":self.table,"target":self.target,"input":self.raw,
                "receipt":self.receipt,"observedAt":int(self.now)}
    def publish(self,data,prior_hash,prepare_hash,apply_before):
        self.writes+=1
        assert prior_hash==renewal.sha(self.raw) and prepare_hash==self.binding["prepareSHA256"]
        if self.mode=="before":
            raise OSError("interrupted before replace")
        self.raw=data; v=renewal.doh.strict_json(data)["refresh"]
        self.target=v["target"]
        self.table=readback(self.plan["namespacePolicies"]["relay-a"],
                 {"val":self.target["ipv4"],"timeout":v["timeoutSeconds"],"expires":v["timeoutSeconds"]})
        self.receipt={"inputSHA256":renewal.sha(data),"mode":native.MODE,
                      "observedAt":int(self.now),"table":self.table}
        if self.mode=="after":
            raise OSError("ack lost after replace")
    def confirm(self,digest,deadline_monotonic):
        self.confirms+=1
        if self.mode=="lost":
            raise TimeoutError()
        if self.mode=="late":
            self.step(8)
        if self.mode=="clock":
            self.now+=2
        if self.mode=="restart":
            self.binding={**self.binding,"controllerInstance":"b"*64+"@2026-12-28T01:00:03.000000000Z"}
        if self.mode=="wrong_hash":
            self.receipt={**self.receipt,"inputSHA256":"d"*64}
        if self.mode=="wrong_target":
            self.target={**self.target,"slot":"c"}
        if self.mode=="empty_table":
            self.table=readback(self.plan["namespacePolicies"]["relay-a"])
        if self.mode=="wrong_observed":
            self.receipt={**self.receipt,"observedAt":int(self.now)+3}
        return self.snapshot()


class OneShot(unittest.TestCase):
    def make(self,mode=None):
        p=plan(); prep=prepared(p); b=binding(p,prep)
        x=Fake(p,prep,b,mode)
        return p,prep,b,x
    def run_once(self,p,prep,b,x,obs=None):
        return renewal.renew_once(p,prep,"a",obs or receipt(),b,x,
                                  wall=x.wall,monotonic=x.monotonic)
    def test_acknowledged_and_lost_ack_exactly_one_write(self):
        for mode,ack in ((None,True),("after",False)):
            p,prep,b,x=self.make(mode)
            result=self.run_once(p,prep,b,x)
            self.assertEqual(result["state"],"verified")
            self.assertEqual(result["transferAcknowledged"],ack)
            self.assertEqual(result["inputSHA256"],renewal.sha(x.raw))
            self.assertLess(result["confirmedAt"],result["renewBy"])
            self.assertLess(result["renewBy"],result["expires"])
            self.assertEqual((x.writes,x.confirms),(1,1))
    def test_interruption_and_wrong_receipt_hold_no_retry(self):
        for mode in ("before","lost","late","clock","restart","wrong_hash",
                     "wrong_target","empty_table","wrong_observed"):
            with self.subTest(mode=mode):
                p,prep,b,x=self.make(mode)
                with self.assertRaises(renewal.RenewalUnconfirmed):
                    self.run_once(p,prep,b,x)
                self.assertEqual((x.writes,x.confirms),(1,1))
                if mode=="before":
                    self.assertIsNone(x.raw)
    def test_stale_binding_or_unbound_live_state_before_publication(self):
        p,prep,b,x=self.make()
        x.binding={**b,"relayInstance":"a"*64+"@2026-12-28T01:00:09.000000000Z"}
        with self.assertRaises(ValueError):
            self.run_once(p,prep,b,x)
        self.assertEqual(x.writes,0)
        x.binding=b
        x.table=readback(p["namespacePolicies"]["relay-a"],{"val":"8.8.8.8","timeout":20,"expires":18})
        with self.assertRaises(ValueError):
            self.run_once(p,prep,b,x)
        self.assertEqual(x.writes,0)
    def test_old_receipt_not_enough_and_replay_not_written(self):
        p,prep,b,x=self.make()
        self.run_once(p,prep,b,x)
        with self.assertRaises(ValueError):
            self.run_once(p,prep,b,x) # same-second identical input
        self.assertEqual(x.writes,1)
        x.target={**x.target,"ipv4":"9.9.9.9"}
        with self.assertRaises(ValueError):
            self.run_once(p,prep,b,x)
        self.assertEqual(x.writes,1)
    def test_empty_kernel_requires_resolved_prior_input(self):
        p,prep,b,x=self.make()
        x.raw=b"pending"
        with self.assertRaises(ValueError):
            self.run_once(p,prep,b,x)
        self.assertEqual(x.writes,0)
        x.receipt={"inputSHA256":"1"*64,"mode":native.MODE,"state":"held","observedAt":1001}
        with self.assertRaises(ValueError):
            self.run_once(p,prep,b,x)
        x.receipt["inputSHA256"]=renewal.sha(x.raw)
        self.run_once(p,prep,b,x) # confirmed hold permits fresh good input
        self.assertEqual(x.writes,1)
        p,prep,b,x=self.make()
        self.run_once(p,prep,b,x)
        x.table=readback(p["namespacePolicies"]["relay-a"])
        x.step(2)
        with self.assertRaises(ValueError):
            self.run_once(p,prep,b,x,receipt(start=1003,complete=1004))
        self.assertEqual(x.writes,1)
        x.now=1040.1;x.mono=58.1
        self.run_once(p,prep,b,x,receipt(start=1039,complete=1040))
        self.assertEqual(x.writes,2)

    def test_current_observed_lease_already_expired(self):
        p,prep,b,x=self.make()
        self.run_once(p,prep,b,x)
        x.step(3)
        target=x.target
        x.table=readback(p["namespacePolicies"]["relay-a"],
            {"val":target["ipv4"],"timeout":34,"expires":1})
        old=x.snapshot
        def stale():
            data=old();data["observedAt"]-=3;return data
        x.snapshot=stale
        with self.assertRaises(ValueError):
            self.run_once(p,prep,b,x,receipt(start=1004,complete=1005))
        self.assertEqual(x.writes,1)

    def test_new_timestamp_required_for_active_lease(self):
        p,prep,b,x=self.make()
        self.run_once(p,prep,b,x); x.step(2)
        with self.assertRaises(ValueError):
            self.run_once(p,prep,b,x)
        self.assertEqual(x.writes,1)

    def test_invalid_dns_after_prior_valid_does_not_extend_lease(self):
        p,prep,b,x=self.make()
        self.run_once(p,prep,b,x)
        old=bytes(x.raw)
        x.step(2)
        with self.assertRaises(ValueError):
            self.run_once(p,prep,b,x,receipt(ttl=12))
        self.assertEqual(x.raw,old)
        self.assertEqual(x.writes,1)


class Inbox(unittest.TestCase):
    def setUp(self):
        self.parent=tempfile.TemporaryDirectory(); self.addCleanup(self.parent.cleanup)
        self.root=Path(self.parent.name)
        self.p=plan(); self.prep=prepared(self.p)
        self.prep_bytes=native.encoded(self.prep)
        (self.root/"prepare.json").write_bytes(self.prep_bytes)
        (self.root/"prepare.json").chmod(0o600)
        self.prepare_hash=hashlib.sha256(self.prep_bytes).hexdigest()
        self.data=native.encoded(native.build_refresh(self.p,self.prep,"a","8.8.8.8",1000,1040,1002))
    def publish(self,prior=None):
        with patch.object(renewal.time,"time",return_value=1002.2):
            renewal.atomic_publish(self.root,self.data,prior,self.prepare_hash,1004)
    def test_atomic_and_input_cas_no_overwrite(self):
        self.publish()
        self.assertEqual((self.root/"refresh.json").read_bytes(),self.data)
        self.assertEqual((self.root/"refresh.json").stat().st_mode & 0o777,0o600)
        for prior in (None,renewal.sha(self.data)):
            with self.assertRaises(ValueError):
                self.publish(prior)
        self.assertEqual((self.root/"refresh.json").read_bytes(),self.data)
    def test_interrupt_before_replace_preserves_previous_and_cleanup(self):
        old=b"old-verified-fixture"
        (self.root/"refresh.json").write_bytes(old); (self.root/"refresh.json").chmod(0o600)
        with patch.object(renewal.os,"replace",side_effect=OSError("lost before commit")):
            with self.assertRaises(OSError):
                self.publish(renewal.sha(old))
        self.assertEqual((self.root/"refresh.json").read_bytes(),old)
        self.assertEqual(list(self.root.glob(".renewal-*")), [self.root/".renewal-lock"])
    def test_prepare_race_and_deadline_rechecked_after_fsync(self):
        with patch.object(renewal.time,"time",side_effect=[1002.2,1004.0]):
            with self.assertRaises(ValueError):
                renewal.atomic_publish(self.root,self.data,None,self.prepare_hash,1004)
        self.assertFalse((self.root/"refresh.json").exists())
        (self.root/"prepare.json").write_bytes(b"new-generation")
        with self.assertRaises(ValueError):
            self.publish()
        self.assertFalse((self.root/"refresh.json").exists())
    def test_overlap_and_symlink_denied(self):
        path=self.root/".renewal-lock"
        with path.open("wb") as lock:
            path.chmod(0o600)
            fcntl.flock(lock,fcntl.LOCK_EX | fcntl.LOCK_NB)
            with self.assertRaises(BlockingIOError):
                self.publish()
        path.unlink()
        path.symlink_to(self.root/"prepare.json")
        with self.assertRaises(OSError):
            self.publish()
        self.assertFalse((self.root/"refresh.json").exists())
