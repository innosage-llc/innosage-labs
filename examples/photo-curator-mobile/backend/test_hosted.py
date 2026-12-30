"""Synthetic wire tests. All three fake workers can claim here to stress isolation."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
import http.client
import json
from pathlib import Path
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

from cryptography import x509
from cryptography.hazmat.primitives import serialization

from backend.hosted import CONSENT, SLOTS, HOSTED_AUTHORITY, Gateway, Registry, Target, digest, inventory, paid_route
from backend.hosted_worker import Worker
from backend.test_recovery import final
from backend.test_server import job, upload


class Hosted(unittest.TestCase):
    def setUp(self):
        self.resources = ExitStack()
        self.addCleanup(self.resources.close)
        self.root = Path(self.resources.enter_context(tempfile.TemporaryDirectory())).resolve()
        self.now = int(time.time())
        self.codes = {slot: slot * 43 for slot in SLOTS}
        self.targets = {}
        self.workers = {}
        self.worker_threads = {}
        for i,slot in enumerate(SLOTS):
            token = str(i) * 43
            secret = self.root / (slot+"-bootstrap")
            secret.write_text(token)
            secret.chmod(0o600)
            worker=self.worker(slot,digest(token))
            pem=self.root / (slot+".pem")
            certificate=x509.load_pem_x509_certificate((worker.state/"identity.pem").read_bytes())
            pem.write_bytes(certificate.public_bytes(serialization.Encoding.PEM))
            self.targets[slot]=Target("127.0.0.1",worker.server_address[1],worker.pin,pem,secret)
        self.invites={slot:{"digest":digest(code),"expires":self.now+90}
                      for slot,code in self.codes.items()}
        self.registry=None
        self.gateway=None
        self.addCleanup(self.stop_gateway)
        self.start_gateway(self.invites)

    def worker(self, slot, bootstrap, port=0):
        worker=Worker(self.root/slot,"127.0.0.1",port,"127.0.0.1",bootstrap,
                      reviewer=final,clock=lambda:self.now)
        thread=threading.Thread(target=worker.serve_forever,args=(.02,))
        thread.start()
        self.workers[slot]=worker
        self.worker_threads[slot]=thread
        if not port:
            self.resources.callback(self.stop_worker,slot)
        return worker

    def stop_worker(self,slot):
        if slot in self.workers:
            self.workers[slot].shutdown()
            self.worker_threads[slot].join(timeout=3)
            self.workers.pop(slot).server_close()

    def start_gateway(self,invites=None):
        self.registry=Registry(self.root/"gateway",self.targets,invites,clock=lambda:self.now)
        self.gateway=Gateway(self.registry,0,HOSTED_AUTHORITY)
        self.thread=threading.Thread(target=self.gateway.serve_forever,args=(.02,))
        self.thread.start()

    def stop_gateway(self):
        if self.gateway:
            self.gateway.shutdown()
            self.thread.join(timeout=3)
            self.gateway.server_close()
            self.gateway=None
        if self.registry:
            self.registry.close()
            self.registry=None

    def call(self,method,path,body=None,token=None,status=200,headers=None):
        link=http.client.HTTPConnection("127.0.0.1",self.gateway.server_address[1],timeout=5)
        try:
            fields={"Host":HOSTED_AUTHORITY,"Content-Type":"application/json",
                    "X-Curator-Consent":CONSENT,"X-Curator-Settings":"1"}
            if token:
                fields["Authorization"]="Bearer "+token
            fields.update(headers or {})
            link.request(method,path,None if body is None else json.dumps(body),fields)
            response=link.getresponse()
            data=json.loads(response.read())
            self.assertEqual(response.status,status)
            self.assertEqual(response.getheader("Cache-Control"),"no-store")
            return data
        finally:
            link.close()

    def claim(self,slot):
        r=self.call("POST","/v3/invite/claim",{"code":self.codes[slot]})
        self.assertEqual(set(r),{"token","mode","provider"})
        self.assertEqual((r["mode"],r["provider"]),("live","OpenAI"))
        return r["token"]

    def test_auth_and_same_job_id_no_cross_tenant(self):
        tokens={slot:self.claim(slot) for slot in SLOTS}
        self.assertEqual(len(set(tokens.values())),3)
        task=job(count=1)
        path="/v2/jobs/"+task["id"]
        self.call("POST","/v2/jobs",task,tokens["a"])
        self.call("GET",path,token=tokens["b"],status=404)
        self.call("GET",path,token=tokens["c"],status=404)
        self.call("POST","/v2/jobs",task,tokens["b"])
        self.call("DELETE",path,token=tokens["a"])
        self.call("GET",path,token=tokens["a"],status=404)
        self.call("GET",path,token=tokens["b"])
        self.call("DELETE","/v1/device",token=tokens["b"])
        self.call("GET",path,token=tokens["b"],status=401)
        self.call("GET","/v2/budget",token=tokens["c"])
        self.call("POST","/v3/invite/claim",{"code":self.codes["b"]},status=401)

    def test_atomic_claim_expiry_and_restart(self):
        def attempt(_):
            try:
                return self.claim("a")
            except AssertionError:
                return None
        with ThreadPoolExecutor(max_workers=6) as pool:
            successful=[v for v in pool.map(attempt,range(6)) if v]
        self.assertEqual(len(successful),1)
        self.now+=91
        self.call("POST","/v3/invite/claim",{"code":self.codes["b"]},status=410)
        self.stop_gateway()
        self.start_gateway()
        self.call("GET","/v2/budget",token=successful[0])
        self.call("POST","/v3/invite/claim",{"code":self.codes["a"]},status=401)
        self.assertEqual(self.call("GET","/v2/budget",token=successful[0])["totalCents"],110)

    def test_ambiguous_claim_consumed_before_io(self):
        with patch.object(Target,"call",side_effect=OSError("synthetic interrupted claim")):
            self.call("POST","/v3/invite/claim",{"code":self.codes["a"]},status=503)
        self.stop_gateway()
        self.start_gateway()
        self.call("POST","/v3/invite/claim",{"code":self.codes["a"]},status=401)

    def test_route_boundary_rejects_unapproved_inputs(self):
        token=self.claim("a")
        for path in ("/v1/pair","/internal/claim","/internal/budget","/internal/dispatch-state","/health","/v3/service?tenant=b"):
            self.call("GET",path,token=token,status=400 if "?" in path else 404)
        self.call("GET","/v2/budget",token="z"*43,status=401)
        for wrong in ("evil.test", "photo-curator-staging.innosage.co",
                      "photo-curator-staging.innosage.co:443", "photo-curator-staging.innosage.co:08443",
                      "PHOTO-CURATOR-STAGING.innosage.co:8443", "photo-curator-staging.innosage.co:8444"):
            self.call("GET","/v2/budget",token=token,status=400,headers={"Host":wrong})
            with self.assertRaises(ValueError):
                Gateway(self.registry, 0, wrong)
        self.call("POST","/v2/jobs",job(count=1),token,status=403,
                  headers={"X-Curator-Consent":"unexpected"})
        self.call("GET","/v2/budget",token=token,status=400,headers={"Origin":"https://evil.test"})

    def test_synthetic_reservation_does_not_multiply_by_workers(self):
        tokens = {slot:self.claim(slot) for slot in SLOTS}
        def unavailable(**_):
            raise RuntimeError("synthetic uncertain provider outcome")
        for worker in self.workers.values():
            worker.ledger.review = unavailable

        def review(slot):
            for index in range(2):
                if index and self.workers[slot].ledger.managed_trial:
                    state = self.call("POST",path+"/action",{"action":"retry","revision":state["revision"]},tokens[slot])
                else:
                    body = job(count=1)
                    path = "/v2/jobs/"+body["id"]
                    state = self.call("POST","/v2/jobs",body,tokens[slot])
                if state["requests"]:
                    state = self.call("POST",path+"/evidence",upload(state["requests"][0]),tokens[slot])
                for _ in range(100):
                    if state["status"] != "reviewing":
                        break
                    time.sleep(.01)
                    state = self.call("GET",path,token=tokens[slot])
                self.assertNotEqual(state["status"],"reviewing")
                for _ in range(100):
                    if not self.workers[slot].ledger.private_dispatch_state()["inFlight"]:
                        break
                    time.sleep(.01)
                self.assertFalse(self.workers[slot].ledger.private_dispatch_state()["inFlight"])
            self.call("POST","/v2/jobs",job(count=1),tokens[slot],status=429)
        review("a")
        for slot in ("b", "c"):
            self.call("POST","/v2/jobs",job(count=1),tokens[slot],status=429)
        self.assertEqual(self.registry.budget()["reservedOrSpentMicros"],1080000)
        self.assertEqual(self.registry.budget()["totalCents"],110)

    def test_cohort_blocks_concurrent_paid_and_cancelled_inflight_then_anomaly(self):
        tokens = {slot:self.claim(slot) for slot in SLOTS}
        jobs = {}
        for slot in SLOTS:
            body = job(count=1)
            path = "/v2/jobs/"+body["id"]
            state = self.call("POST", "/v2/jobs", body, tokens[slot])
            jobs[slot] = (path, state)
        started, release = threading.Event(), threading.Event()
        calls = []
        def anomalous(**params):
            with params["guard"]():
                calls.append("a")
            started.set()
            self.assertTrue(release.wait(5))
            result = final(**params)
            result["usage"]["usd"] = .65
            return result
        def blocked(**params):
            calls.append("unexpected")
            return final(**params)
        self.workers["a"].ledger.review = anomalous
        for slot in ("b", "c"):
            self.workers[slot].ledger.review = blocked
        path, state = jobs["a"]
        try:
            self.call("POST",path+"/evidence",upload(state["requests"][0]),tokens["a"])
            self.assertTrue(started.wait(3))
            def attempt(slot):
                p, snapshot = jobs[slot]
                self.call("POST",p+"/evidence",upload(snapshot["requests"][0]),tokens[slot],status=503)
            with ThreadPoolExecutor(max_workers=2) as pool:
                list(pool.map(attempt, ("b", "c")))
            self.call("POST",path+"/action",{"action":"cancel"},tokens["a"])
            self.assertTrue(self.workers["a"].ledger.private_dispatch_state()["inFlight"])
            attempt("b")
        finally:
            release.set()
        for _ in range(100):
            if not self.workers["a"].ledger.private_dispatch_state()["inFlight"]:
                break
            time.sleep(.01)
        self.assertFalse(self.workers["a"].ledger.private_dispatch_state()["inFlight"])
        self.assertTrue(self.registry.budget()["meteringHold"])
        self.assertEqual(self.registry.budget()["reservedOrSpentMicros"],650000)
        self.assertEqual(calls, ["a"])
        self.stop_gateway()
        self.start_gateway()
        attempt("b")
        self.call("GET",jobs["b"][0],token=tokens["b"])
        self.call("POST",jobs["b"][0]+"/action",{"action":"cancel"},tokens["b"])
        self.call("DELETE",jobs["c"][0],token=tokens["c"])
        self.call("DELETE","/v1/device",token=tokens["c"])

    def test_unknown_state_prevents_dispatch_and_lost_response_latches(self):
        a,b = self.claim("a"),self.claim("b")
        original = Target.call
        forwarded = []
        def unknown(target, method, path, *args, **kwargs):
            if path == "/internal/dispatch-state" and target is self.targets["c"]:
                raise OSError("synthetic offline worker")
            if path == "/v2/jobs":
                forwarded.append(path)
            return original(target,method,path,*args,**kwargs)
        with patch.object(Target, "call", unknown):
            self.call("POST","/v2/jobs",job(count=1),a,status=503)
        self.assertEqual(forwarded, [])
        self.assertFalse(self.registry.dispatch_status()["pendingDispatch"])
        body = job(count=1)
        path = "/v2/jobs/"+body["id"]
        def lost(target, method, route, *args, **kwargs):
            value = original(target,method,route,*args,**kwargs)
            if route == "/v2/jobs":
                raise OSError("synthetic lost response after worker committed")
            return value
        with patch.object(Target,"call",lost):
            self.call("POST","/v2/jobs",body,a,status=503)
        self.call("GET",path,token=a)
        receipt = self.registry.dispatch_status()
        self.assertTrue(receipt["pendingDispatch"])
        self.assertEqual(receipt["pendingReceipt"], dict(slot="a",path="/v2/jobs",job=body["id"],started=self.now))
        self.assertNotIn(a,json.dumps(receipt))
        self.stop_gateway()
        self.start_gateway()
        self.call("POST","/v2/jobs",job(count=1),b,status=503)
        self.call("DELETE",path,token=a)
        self.assertEqual(self.registry.dispatch_status()["pendingReceipt"],receipt["pendingReceipt"])
        self.assertTrue(self.registry.dispatch_status()["pendingDispatch"])

    def test_known_worker_rejection_does_not_latch_and_actions_cannot_disguise_work(self):
        a = self.claim("a")
        self.call("POST","/v2/jobs",{},a,status=400)
        self.assertFalse(self.registry.dispatch_status()["pendingDispatch"])
        body=job(count=1)
        path="/v2/jobs/"+body["id"]
        self.call("POST","/v2/jobs",body,a)
        self.assertTrue(paid_route("POST",path+"/action",{"action":"retry","revision":0}))
        self.assertTrue(paid_route("POST",path+"/action",{"action":"audio","enabled":True}))
        self.assertFalse(paid_route("POST",path+"/action",{"action":"audio","enabled":False}))
        with self.workers["c"].ledger.lock,self.workers["c"].ledger.db:
            self.workers["c"].ledger.db.execute("INSERT INTO metering_hold VALUES(1)")
        self.call("POST",path+"/action",{"action":"cancel","instruction":"disguised"},a,status=400)
        self.call("POST",path+"/action",{"action":"audio","enabled":1},a,status=400)
        self.call("POST",path+"/action",{"action":"audio","enabled":True},a,status=503)
        self.call("POST",path+"/action",{"action":"cancel"},a)
        self.call("GET",path+"/export",token=a)

    def test_persistent_spend_partition_and_restart(self):
        tokens={slot:self.claim(slot) for slot in SLOTS}
        # Simulate failed/uncertain reserved turns in each actual worker SQLite
        # ledger; no provider, clock, or spend top-up in the route layer.
        for slot,worker in self.workers.items():
            with worker.ledger.lock,worker.ledger.db:
                worker.ledger.db.execute("UPDATE spend SET micros=1080000")
            self.assertEqual(self.call("GET","/v2/budget",token=tokens[slot])["remainingCents"],2)
            self.call("POST","/v2/jobs",job(count=1),tokens[slot],status=429 if slot=="a" else 503)
        self.assertTrue(self.registry.budget()["meteringHold"])
        self.assertEqual(self.registry.budget()["reservedOrSpentMicros"],3240000)
        a=self.targets["a"]
        self.stop_worker("a")
        self.worker("a",digest(a.bootstrap()),a.port)
        self.assertEqual(self.call("GET","/v2/budget",token=tokens["a"])["remainingCents"],2)
        self.call("DELETE","/v1/device",token=tokens["a"])
        self.assertEqual(self.registry.budget()["reservedOrSpentMicros"],3240000)
        self.call("POST","/v3/invite/claim",{"code":self.codes["a"]},status=401)


    def test_inventory_readonly_and_raw_overcap(self):
        first = inventory(self.root/"gateway", HOSTED_AUTHORITY, self.targets)
        self.assertEqual(set(first["slots"]),set(SLOTS))
        self.assertFalse(first["slots"]["a"]["hasRecordedRouteToken"])
        token=self.claim("a")
        second=inventory(self.root/"gateway",HOSTED_AUTHORITY,self.targets)
        self.assertEqual(first["workerBindingSHA256"],second["workerBindingSHA256"])
        self.assertIs(type(second["observedAt"]),int)
        self.assertLessEqual(first["observedAt"],second["observedAt"])
        self.assertLessEqual(abs(time.time()-second["observedAt"]),3)
        self.assertEqual(second["slots"]["a"],{"inviteSHA256":digest(self.codes["a"]),
            "consumed":True,"expires":self.now+90,"hasRecordedRouteToken":True})
        self.assertNotIn(token,json.dumps(second))
        self.assertNotIn(digest(token),json.dumps(second))
        worker=self.workers["a"]
        with worker.ledger.lock,worker.ledger.db:
            worker.ledger.db.execute("UPDATE spend SET micros=1200000")
        report=self.registry.budget()
        self.assertEqual(report["reservedOrSpentMicros"],1200000)
        self.assertTrue(report["overCap"])
        self.assertTrue(report["meteringHold"])
        self.assertTrue(report["workers"]["a"]["overCap"])
        self.assertFalse(report["workers"]["b"]["overCap"])
        self.call("DELETE","/v1/device",token=token)
        self.call("GET","/v2/budget",token=token,status=401)
        historical=inventory(self.root/"gateway",HOSTED_AUTHORITY,self.targets)
        # This flag records a historically issued route token only. The
        # revoked device is no longer authenticated by its worker.
        self.assertTrue(historical["slots"]["a"]["hasRecordedRouteToken"])



if __name__=="__main__":
    unittest.main()
