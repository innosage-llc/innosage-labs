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
        manager=CredentialManager(self.root/slot,self.vaults[slot],default_funding="trial",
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

    def test_three_tenant_byok_and_no_fallback_through_gateway(self):
        tokens={slot:self.claim(slot) for slot in SLOTS}
        byok="sk-synthetic-byok-"+("a"*8)
        self.assertEqual(self.call("POST","/v3/credentials",{"key":byok},tokens["a"]),
                         {"funding":"byok","ready":True,"supportsBYOK":True,"provider":"OpenAI"})
        for slot in ("b","c"):
            self.assertEqual(self.call("GET","/v3/service",token=tokens[slot])["funding"],"trial")
        self.assertNotIn(byok.encode(),(self.root/"a"/"credentials.vault").read_bytes())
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
        self.assertEqual(self.synthetic_sends["a"],[byok])
        self.assertEqual(self.synthetic_sends["b"],["sk-synthetic-trial-"+"b"*8])
        self.assertEqual(self.synthetic_sends["c"],["sk-synthetic-trial-"+"c"*8])
        before=self.call("GET","/v2/budget",token=tokens["a"])
        self.assertEqual(self.call("DELETE","/v3/credentials",token=tokens["a"])["funding"],"disabled")
        a=self.targets["a"]
        from backend.hosted import digest
        self.stop_worker("a")
        self.worker("a",digest(a.bootstrap()),a.port)
        self.assertEqual(self.call("GET","/v3/service",token=tokens["a"])["funding"],"disabled")
        self.call("POST","/v2/jobs",job(count=1),tokens["a"],status=403)
        self.assertEqual(self.call("GET","/v2/budget",token=tokens["a"]),before)
        self.assertEqual(self.call("GET","/v3/service",token=tokens["b"])["funding"],"trial")
        self.assertEqual(self.call("GET","/v3/service",token=tokens["c"])["funding"],"trial")
        self.call("POST","/v3/funding",{"funding":"trial"},tokens["a"],status=409)
        self.call("DELETE",paths["a"],token=tokens["a"])
        restored=self.call("POST","/v3/funding",{"funding":"trial"},tokens["a"])
        self.assertEqual(restored,{"funding":"trial","ready":True,"supportsBYOK":True,"provider":"OpenAI"})
        self.assertEqual(self.call("GET","/v2/budget",token=tokens["a"]),before)
        self.assertEqual(self.synthetic_sends["a"],[byok])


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
                return CredentialManager(state,vault,default_funding="trial",operator_key=None)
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
