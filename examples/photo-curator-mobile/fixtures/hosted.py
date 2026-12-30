"""Generated-media simulator only. Real installation routing and TLS, scripted inference."""
from contextlib import ExitStack, closing, contextmanager
import base64
import ipaddress
import json
from pathlib import Path
import secrets
import threading
import time

from cryptography import x509
from cryptography.fernet import Fernet
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec

from backend.app_attest import client_hash, key_id

from backend.credentials import CredentialManager
from backend.hosted import Gateway, GatewayHandler, HOSTED_AUTHORITY, Registry, SLOTS, Target, digest
from backend.hosted_worker import Worker, project_credential
from backend.protocol import Error
from backend.server import identity
from backend.test_recovery import final
from scripts.prepare_hosted_project import prepare


POLICY = dict(appID="EXAMPLE123.org.example.Weekend", build="1",
              internalDistributionSHA256=digest("test-only"))


class SimulatorProof:
    """Only in the loopback harness. Neither this nor the signer ships in Release."""

    @staticmethod
    def verify(point, signature, message):
        try:
            public = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), point)
            public.verify(signature, message, ec.ECDSA(hashes.SHA256()))
        except Exception:
            raise Error(401) from None

    def attest(self, key, encoded, request_hash):
        blob = base64.b64decode(encoded)
        self.verify(blob[:65], blob[65:], request_hash)
        return blob[:65]

    def assertion(self, point, encoded, request_hash):
        blob = base64.b64decode(encoded)
        self.verify(point, blob[4:], blob[:4] + request_hash)
        return int.from_bytes(blob[:4], "big")


class SimulatedPhone:
    def __init__(self):
        self.private = ec.generate_private_key(ec.SECP256R1())
        self.point = self.private.public_key().public_bytes(
            serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
        self.key = key_id(self.point)
        self.counter = 0

    def sign(self, prefix, message):
        return base64.b64encode(prefix + self.private.sign(message, ec.ECDSA(hashes.SHA256()))).decode()

    def registration(self, challenge):
        return dict(key=self.key, challenge=challenge,
                    attestation=self.sign(self.point, client_hash("register", self.key, challenge)))

    def assertion(self, challenge, method, path, body_digest, consent):
        self.counter += 1
        count = self.counter.to_bytes(4, "big")
        message = client_hash("request", self.key, challenge, method, path, body_digest, consent)
        return self.sign(count, count + message)

    def worker_token(self, registry):
        registry.register(**self.registration(registry.challenge(self.key)["challenge"]))
        nonce = registry.challenge(self.key)["challenge"]
        args = ("GET", "/v2/budget", digest(""), "")
        return registry.authenticate(self.key, nonce, self.assertion(nonce, *args), *args)[1]


def private(path, data):
    path.write_bytes(data)
    path.chmod(0o600)


def serve(stack, server):
    stack.enter_context(server)
    thread = threading.Thread(target=server.serve_forever, args=(.02,))
    thread.start()
    stack.callback(thread.join)
    stack.callback(server.shutdown)


def prepare_fixture(root, project_cents):
    root = Path(root).resolve()
    now = int(time.time())
    for slot in SLOTS:
        role = root / ("worker-" + slot)
        role.mkdir(mode=0o700)
        private(role / "bootstrap", secrets.token_urlsafe(32).encode())
        private(role / "vault", Fernet.generate_key())
    ref = root / "fake-reference"
    private(ref, b"sk-proj-synthetic-fixture-only")
    prepared = root / "prepared"
    prepare(root, ref, prepared, project_cents=project_cents, device_policy=POLICY, not_before=now, expires_at=now + 1800)
    return ref, prepared


@contextmanager
def hosted(root, *, interrupt=False, project_cents=500, reviewer=None, unavailable_first=False):
    """Fresh, private role inputs. This fixture has no ambient provider path."""
    root = Path(root).resolve()
    ref, prepared = prepare_fixture(root, project_cents)
    project = json.loads((prepared / "gateway/project").read_bytes())
    counts = dict(claims=0, creates=0, uploads=0, interrupted=0, simulatedCalls=0,
                  deletes=0, revokes=0, replacements=0)
    workers, targets = {}, {}

    def simulated(key, *, guard, **params):
        with guard():
            if key.encode() != ref.read_bytes():
                raise ValueError("Wrong synthetic reference")
            counts["simulatedCalls"] += 1
        if reviewer is not None:
            return reviewer(**params)
        result = final(**params)
        for choice in result["decisions"]:
            choice["pick"] = choice["asset"] == "a001"
            choice["reason"] = ("Simulated pick. The face appears sharper." if choice["pick"] else
                                "Simulated alternative. The face appears blurred.")
        return result

    class InterruptedReply(GatewayHandler):
        def _route(self):
            if unavailable_first and self.path == "/v3/device/challenge" and "unavailable" not in counts:
                self._body()
                counts["unavailable"] = 1
                raise Error(503)
            if unavailable_first and self.path == "/v3/device/register":
                time.sleep(10)  # Exercise local selection while verification is pending.
            response = super()._route()
            if self.path == "/v3/device/register":
                counts["claims"] += 1
            elif self.path == "/v2/jobs":
                counts["creates"] += 1
            elif self.path.endswith("/evidence"):
                counts["uploads"] += 1
                if interrupt and response["status"] == "reviewing" and not counts["interrupted"]:
                    counts["interrupted"] += 1
                    raise Error(503)  # The worker accepted the last upload. Lose only its reply.
            elif self.path.endswith("/action"):
                if any(d["asset"] == "a002" and d["pick"] and d["locked"] for d in response["decisions"]):
                    counts["replacements"] += 1
            elif self.command == "DELETE":
                counts["revokes" if self.path == "/v1/device" else "deletes"] += 1
            return response

    with ExitStack() as stack:
        for slot in SLOTS:
            role = root / ("worker-" + slot)
            vault = (role / "vault").read_bytes()
            bootstrap = role / "bootstrap"
            binding = digest(bootstrap.read_text())
            policy, key = project_credential(prepared / role.name / "trial", vault, slot, binding)
            state = role / "state"
            credentials = CredentialManager(state, vault, default_funding="trial", allow_byok=False,
                                            operator_key=key, reviewer=simulated)
            worker = Worker(state, "127.0.0.1", 0, "127.0.0.1", binding, credentials=credentials,
                            project=policy)
            serve(stack, worker)
            workers[slot] = worker
            leaf = role / "leaf.pem"
            cert = x509.load_pem_x509_certificate((state / "identity.pem").read_bytes())
            leaf.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
            targets[slot] = Target("127.0.0.1", worker.server_address[1], worker.pin, leaf, bootstrap)
        registry = stack.enter_context(closing(Registry(root / "gateway", targets, initialize=True, project=project)))
        registry.attest = SimulatorProof()
        gateway = Gateway(registry, 0, HOSTED_AUTHORITY)
        # Only this local harness terminates TLS instead of the public ingress.
        gateway.authority = "127.0.0.1:" + str(gateway.server_address[1])
        tls, pin = identity(root, ipaddress.ip_address("127.0.0.1"))
        gateway.socket = tls.wrap_socket(gateway.socket, server_side=True)
        gateway.RequestHandlerClass = InterruptedReply
        serve(stack, gateway)
        yield dict(origin="https://" + gateway.authority, pin=pin, mode="live"), counts, registry, workers
