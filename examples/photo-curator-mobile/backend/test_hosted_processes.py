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

from .credentials import CredentialManager
from .hosted import Registry, SLOTS, Target, digest
from .hosted_worker import Worker
from .test_recovery import final
from .test_server import job


def child(state, bootstrap, result):
    manager=CredentialManager(state,Fernet.generate_key(),default_funding="trial",
                              operator_key=lambda:"sk-synthetic-test-key", reviewer=lambda key,**kw:final(**kw))
    with Worker(state,"127.0.0.1",0,"127.0.0.1",bootstrap,credentials=manager) as worker:
        pem=x509.load_pem_x509_certificate((state/"identity.pem").read_bytes())
        result.send((os.getpid(),worker.server_address[1],worker.pin,pem.public_bytes(serialization.Encoding.PEM)))
        result.close()
        worker.run_until_stopped()


class ProcessBoundary(unittest.TestCase):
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
            from .hosted import CONSENT
            targets["a"].call("POST","/v2/jobs",tokens["a"],body,CONSENT)
            from .protocol import Error
            with self.assertRaises(Error) as denied:
                targets["b"].call("GET","/v2/jobs/"+body["id"],tokens["a"])
            self.assertEqual(denied.exception.code,401)
            self.assertEqual(registry.budget()["totalCents"],330)
