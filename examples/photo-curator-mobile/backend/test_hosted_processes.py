"""Process-separated synthetic workers through real TLS. Container policy remains deployment-gated."""
from contextlib import ExitStack
import multiprocessing
import os
from pathlib import Path
import tempfile
import time
import unittest

from cryptography import x509
from cryptography.fernet import Fernet
from cryptography.hazmat.primitives import serialization

from backend.credentials import CredentialManager
from backend.hosted import Registry, SLOTS, Target, digest
from backend.hosted_worker import Worker
from backend.test_recovery import final
from backend.test_server import job, upload


def child(state, bootstrap, result):
    manager=CredentialManager(state,Fernet.generate_key(),default_funding="trial", allow_byok=False,
                              operator_key=lambda:"sk-synthetic-test-key", reviewer=lambda key,**kw:final(**kw))
    with Worker(state,"127.0.0.1",0,"127.0.0.1",bootstrap,credentials=manager) as worker:
        pem=x509.load_pem_x509_certificate((state/"identity.pem").read_bytes())
        result.send((os.getpid(),worker.server_address[1],worker.pin,pem.public_bytes(serialization.Encoding.PEM)))
        result.close()
        worker.run_until_stopped()


def interruptible_child(state, bootstrap, result, started, port=0):
    def review(**params):
        # Simulate successful entry into the provider-send permission guard
        # without sending anything outside this process.
        with params["guard"]():
            pass
        started.set()
        time.sleep(60)
        return final(**params)
    with Worker(state, "127.0.0.1", port, "127.0.0.1", bootstrap, reviewer=review) as worker:
        pem=x509.load_pem_x509_certificate((state/"identity.pem").read_bytes())
        result.send((worker.server_address[1],worker.pin,pem.public_bytes(serialization.Encoding.PEM)))
        result.close()
        worker.run_until_stopped()


class ProcessBoundary(unittest.TestCase):
    def test_worker_killed_after_cancel_retains_private_dispatch_marker(self):
        from backend.hosted import CONSENT
        with ExitStack() as stack:
            root=Path(stack.enter_context(tempfile.TemporaryDirectory())).resolve()
            token="a"*43
            secret=root/"bootstrap"
            secret.write_text(token)
            secret.chmod(0o600)
            context=multiprocessing.get_context("spawn")
            def boot(port=0):
                receiver,sender=context.Pipe(duplex=False)
                started=context.Event()
                p=context.Process(target=interruptible_child,args=(
                    root/"state",digest(token),sender,started,port))
                p.start()
                sender.close()
                def stop():
                    if p.is_alive():
                        p.kill()
                    p.join(5)
                    p.close()
                stack.callback(stop)
                self.assertTrue(receiver.poll(5))
                actual_port,pin,cert=receiver.recv()
                receiver.close()
                return p,started,actual_port,pin,cert
            p,started,port,pin,cert=boot()
            pem=root/"public.pem"
            pem.write_bytes(cert)
            target=Target("127.0.0.1",port,pin,pem,secret)
            owner=target.call("POST","/internal/claim",token,{})["token"]
            body=job(count=1)
            path="/v2/jobs/"+body["id"]
            snapshot=target.call("POST","/v2/jobs",owner,body,CONSENT)
            target.call("POST",path+"/evidence",owner,upload(snapshot["requests"][0]),CONSENT)
            self.assertTrue(started.wait(3))
            target.call("POST",path+"/action",owner,{"action":"cancel"})
            state=target.call("GET","/internal/dispatch-state",token)
            self.assertTrue(state["inFlight"])
            self.assertFalse(state["meteringHold"])
            p.kill()
            p.join(5)
            self.assertFalse(p.is_alive())
            _,_,new_port,new_pin,_=boot(port)
            self.assertEqual((new_port,new_pin),(port,pin))
            state=target.call("GET","/internal/dispatch-state",token)
            self.assertEqual(state,dict(totalCents=110,reservedOrSpentMicros=540000,
                                        meteringHold=True,overCap=False,inFlight=True))
            self.assertEqual(target.call("GET","/v2/budget",owner)["remainingCents"],0)
            target.call("GET",path,owner)
            target.call("DELETE",path,owner)
            self.assertEqual(target.call("GET","/internal/dispatch-state",token),state)

    def test_three_dedicated_worker_processes(self):
        with ExitStack() as stack:
            root=Path(stack.enter_context(tempfile.TemporaryDirectory())).resolve()
            targets={}
            ids=set()
            context=multiprocessing.get_context("spawn")
            for i,slot in enumerate(SLOTS):
                token=str(i)*43
                secret=root/(slot+".secret")
                secret.write_text(token)
                secret.chmod(0o600)
                receiver,sender=context.Pipe(duplex=False)
                process=context.Process(target=child,args=(root/slot,digest(token),sender))
                process.start()
                sender.close()
                def stop(p=process):
                    if p.is_alive():
                        p.terminate()
                    p.join(5)
                    if p.is_alive():
                        p.kill()
                        p.join(2)
                    p.close()
                stack.callback(stop)
                self.assertTrue(receiver.poll(5))
                pid,port,pin,certificate=receiver.recv()
                receiver.close()
                self.assertNotIn(pid,ids)
                self.assertNotEqual(pid,os.getpid())
                ids.add(pid)
                pem=root/(slot+".pem")
                pem.write_bytes(certificate)
                targets[slot]=Target("127.0.0.1",port,pin,pem,secret)
            invites={slot:{"digest":digest(slot*43),"expires":int(time.time())+90} for slot in SLOTS}
            registry=Registry(root/"gateway",targets,invites)
            stack.callback(registry.close)
            tokens={slot:registry.claim(slot*43)["token"] for slot in SLOTS}
            for slot in SLOTS:
                self.assertEqual(registry.target(tokens[slot]).call("GET","/v2/budget",tokens[slot])["totalCents"],110)
            body=job(count=1)
            from backend.hosted import CONSENT
            targets["a"].call("POST","/v2/jobs",tokens["a"],body,CONSENT)
            from backend.protocol import Error
            with self.assertRaises(Error) as denied:
                targets["b"].call("GET","/v2/jobs/"+body["id"],tokens["a"])
            self.assertEqual(denied.exception.code,401)
            self.assertEqual(registry.budget()["totalCents"],330)
