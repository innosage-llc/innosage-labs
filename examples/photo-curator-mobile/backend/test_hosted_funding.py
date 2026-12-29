"""Integrated three-tenant credential route test. No real keys or provider calls."""
import threading
import time
import unittest

from cryptography.fernet import Fernet

from backend.credentials import CredentialManager
from backend.hosted import SLOTS
from backend.hosted_worker import Worker
from backend import test_hosted
from backend.test_recovery import final
from backend.test_server import job, upload


class Funding(test_hosted.Hosted):
    def worker(self, slot, bootstrap, port=0):
        if not hasattr(self,"vaults"):
            self.vaults = {key:Fernet.generate_key() for key in SLOTS}
            self.synthetic_sends = {key:[] for key in SLOTS}
        def reviewer(key, *, guard, **params):
            with guard():
                self.synthetic_sends[slot].append(key)
            return final(**params)
        manager=CredentialManager(self.root/slot,self.vaults[slot],default_funding="trial",allow_byok=False,
                                  operator_key=lambda:"sk-synthetic-trial-"+slot*8,
                                  reviewer=reviewer)
        worker=Worker(self.root/slot,"127.0.0.1",port,"127.0.0.1",bootstrap,
                      credentials=manager,clock=lambda:self.now)
        thread=threading.Thread(target=worker.serve_forever,args=(.02,))
        thread.start()
        self.workers[slot]=worker
        self.worker_threads[slot]=thread
        if not port:
            self.resources.callback(self.stop_worker,slot)
        return worker

    def test_three_managed_tenants_reject_personal_keys_and_preserve_each_budget(self):
        tokens={slot:self.claim(slot) for slot in SLOTS}
        byok="sk-synthetic-byok-"+("a"*8)
        before_vault = (self.root/"a"/"credentials.vault").read_bytes()
        self.call("POST","/v3/credentials",{"key":byok},tokens["a"],status=404)
        self.call("DELETE","/v3/credentials",token=tokens["a"],status=404)
        self.call("POST","/v3/funding",{"funding":"trial"},tokens["a"],status=404)
        self.assertEqual(before_vault, (self.root/"a"/"credentials.vault").read_bytes())
        for slot in SLOTS:
            self.assertEqual(self.call("GET","/v3/service",token=tokens[slot]),
                             {"funding":"trial","ready":True,"supportsBYOK":False,"provider":"OpenAI"})
        self.assertFalse(any(self.synthetic_sends.values()))
        paths={}
        for slot in SLOTS:
            body=job(count=1)
            path="/v2/jobs/"+body["id"]
            paths[slot]=path
            snapshot=self.call("POST","/v2/jobs",body,tokens[slot])
            self.call("POST",path+"/evidence",upload(snapshot["requests"][0]),tokens[slot])
            for _ in range(100):
                snapshot=self.call("GET",path,token=tokens[slot])
                if snapshot["status"]!="reviewing":
                    break
                time.sleep(.01)
            self.assertEqual(snapshot["status"],"complete")
        for slot in SLOTS:
            self.assertEqual(self.synthetic_sends[slot],["sk-synthetic-trial-"+slot*8])
        before=self.call("GET","/v2/budget",token=tokens["a"])
        a=self.targets["a"]
        from backend.hosted import digest
        self.stop_worker("a")
        self.worker("a",digest(a.bootstrap()),a.port)
        self.call("GET",paths["a"]+"/export",token=tokens["a"])
        self.call("DELETE",paths["a"],token=tokens["a"])
        self.call("POST","/v2/jobs",job(count=1),tokens["a"],status=429)
        self.assertEqual(self.call("GET","/v2/budget",token=tokens["a"]),before | {"remainingCents":0})
        self.call("DELETE","/v1/device",token=tokens["a"])
        self.call("GET","/v3/service",token=tokens["a"],status=401)
        self.assertEqual(self.call("GET","/v3/service",token=tokens["b"])["funding"],"trial")


class InertSyntheticSpare(unittest.TestCase):
    def test_unfunded_spare_never_pairs_or_changes_policy_after_restart(self):
        import tempfile
        from pathlib import Path
        from backend.protocol import Error
        from cryptography.fernet import Fernet
        with tempfile.TemporaryDirectory() as folder:
            state = Path(folder)
            vault = Fernet.generate_key()
            def manager():
                return CredentialManager(state,vault,default_funding="trial",allow_byok=False,operator_key=None)
            def worker(enabled):
                return Worker(state,"127.0.0.1",0,"127.0.0.1","d"*64,
                              credentials=manager(),claim_enabled=enabled)
            with worker(False) as spare:
                self.assertFalse(spare.ledger.credentials.status()["ready"])
                self.assertEqual(spare.ledger.private_budget()["reservedOrSpentMicros"],0)
                self.assertFalse(spare.ledger.private_dispatch_state()["inFlight"])
                with self.assertRaises(Error) as held:
                    spare.claim()
                self.assertEqual(held.exception.code,503)
            with self.assertRaises(ValueError):
                worker(True)
            with worker(False) as spare:
                with self.assertRaises(Error):
                    spare.claim()
