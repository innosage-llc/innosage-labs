"""Private HTTPS service for the Photo Curator Mobile demo. Run as python -m backend.server."""

import argparse
import datetime
import hmac
import hashlib
import ipaddress
import json
import os
import re
import secrets
import signal
import socketserver
import ssl
import stat
import sys
import tempfile
import threading
import time
from contextlib import ExitStack, closing
from http.server import BaseHTTPRequestHandler
from pathlib import Path

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID

from .protocol import MAX_BODY, Error, decode_body, fields, require
from .storage import Ledger, Limits, Sponsored, database, digest, private_state

PROVIDERS = {"fixture": "Offline replay", "live": "OpenAI"}
HOSTS = [ipaddress.ip_network(n) for n in
         ("127.0.0.0/8", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")]
PAIR_TTL = 300


def private_file(target, data):
    with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as f:
        try:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
            os.replace(f.name, target)
            return os.fstat(f.fileno()).st_ino
        finally:
            Path(f.name).unlink(missing_ok=True)


def qr_target_available(target, pin):
    """Permit a preallocated empty file or this server's QR left by an abrupt exit."""
    if target.is_symlink():
        return False
    if not target.exists():
        return True
    info = target.stat()
    if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or info.st_nlink != 1:
        return False
    if not info.st_size:
        return True
    if info.st_size > 2048 or info.st_mode & 0o077:
        return False
    try:
        old = decode_body(target.read_bytes())
        fields(old, "v", "origin", "pin", "challenge", "expires", "mode", "provider")
        return old["v"] == 1 and old["pin"] == pin
    except Error:
        return False


def identity(state, address):
    """A persistent leaf keypair. Trust comes from the locally scanned DER pin."""
    pem = state / "identity.pem"
    now = datetime.datetime.now(datetime.UTC)
    if pem.is_symlink():
        raise ValueError("invalid identity")
    if not pem.exists():
        key = ec.generate_private_key(ec.SECP256R1())
        subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Weekend Curator")])
        certificate = (
            x509.CertificateBuilder().subject_name(subject).issuer_name(subject)
            .public_key(key.public_key()).serial_number(x509.random_serial_number())
            .not_valid_before(now - datetime.timedelta(minutes=5))
            .not_valid_after(now + datetime.timedelta(days=365))
            .add_extension(x509.SubjectAlternativeName([x509.IPAddress(address)]), critical=False)
            .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
            .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
            .sign(key, hashes.SHA256())
        )
        private_file(pem, certificate.public_bytes(serialization.Encoding.PEM)
                     + key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                         serialization.NoEncryption()))
    certificate = x509.load_pem_x509_certificate(pem.read_bytes())
    if not certificate.not_valid_before_utc <= now < certificate.not_valid_after_utc:
        raise ValueError("expired server identity")
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    context.load_cert_chain(pem)
    return context, certificate.fingerprint(hashes.SHA256()).hex()


class Service(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = False

    def __init__(self, state, host, port, mode="fixture", *, clock=time.time, reviewer=None,
                 limits=None, network=None, credentials=None, managed_trial=False):
        address = ipaddress.IPv4Address(host)
        if not any(address in net for net in HOSTS) or mode not in PROVIDERS:
            raise ValueError("a local unicast address and supported mode are required")
        self.network = ipaddress.IPv4Network(network) if network else None
        if self.network and (address not in self.network or not any(
                self.network.subnet_of(net) for net in HOSTS)):
            raise ValueError("invalid private subnet")
        if credentials is not None:
            if mode != "live" or not isinstance(limits, (Limits, Sponsored)) or reviewer is not None:
                raise ValueError("Credential manager requires live limits and exclusive reviewer")
            if Path(state).absolute() != credentials.state:
                raise ValueError("Credential state must match worker state")
            reviewer = credentials.review
        if mode == "live" and reviewer is None:
            if not isinstance(limits, Limits):
                raise ValueError("live mode requires explicit limits")
            if not os.environ.get("OPENAI_API_KEY"):
                raise ValueError("live mode requires a server key")
            from .reviewer import review
            reviewer = review
        self.resources = ExitStack()
        self.connections = threading.BoundedSemaphore(12)
        self.pair_lock = threading.Lock()
        self.challenge = None
        self.expires = 0
        self.qr_file = None
        self.mode, self.provider = mode, PROVIDERS[mode]
        self.clock, self.next_sweep = clock, 0
        state = Path(state)
        self.state = state.resolve()
        try:
            self.resources.enter_context(private_state(state))
            if isinstance(limits, Sponsored):
                # Initial provisioning owns an empty directory. Never rebuild
                # lost accounting under a previously pinned worker identity.
                present = {entry.name for entry in state.iterdir()} - {"owner.lock"}
                required = {"identity.pem", "curator.sqlite", "credentials.vault"}
                if present and not required <= present:
                    raise ValueError("Incomplete sponsored worker state")
            if credentials is not None:
                credentials.reload()
            # A bad first bind must not pin state to an unusable address.
            super().__init__((str(address), port), Handler)
            self.context, self.pin = identity(state, address)
            self.authority = f"{address}:{self.server_address[1]}"
            self.origin = "https://" + self.authority
            self.ledger = Ledger(state, self.origin, mode, self.provider, clock, reviewer, limits, credentials,
                                 managed_trial=managed_trial)
            self.resources.callback(self.ledger.close)
        except BaseException:
            if hasattr(self, "socket"):
                super().server_close()
            self.resources.close()
            raise

    def _clear_code(self):
        self.challenge = None
        if self.qr_file:
            path, ino = self.qr_file
            if path.exists() and path.lstat().st_ino == ino:
                path.unlink(missing_ok=True)
            self.qr_file = None

    def pairing(self, target=None):
        with self.pair_lock:
            self._clear_code()
            nonce = secrets.token_urlsafe(32)
            self.expires = int(self.clock()) + PAIR_TTL
            qr = dict(v=1, origin=self.origin, pin=self.pin, challenge=nonce, expires=self.expires,
                      mode=self.mode, provider=self.provider)
            if target is not None:
                if (target.resolve() == self.state / "owner.lock"
                        or not qr_target_available(target, self.pin)):
                    raise ValueError("choose an unused QR file")
                ino = private_file(target, json.dumps(qr, separators=(",", ":")).encode())
                self.qr_file = target, ino
            self.challenge = digest(nonce)
            return qr

    def pair(self, body):
        fields(body, "origin", "challenge")
        nonce = body["challenge"]
        require(type(nonce) is str and nonce.isascii() and len(nonce) <= 256)
        with self.pair_lock:
            if self.clock() >= self.expires:
                self._clear_code()
                raise Error(410)
            require(body["origin"] == self.origin and self.challenge
                    and hmac.compare_digest(digest(nonce), self.challenge), 401)
            self._clear_code()
            return self.ledger.register()

    def verify_request(self, request, client_address):
        return self.network is None or ipaddress.ip_address(client_address[0]) in self.network

    def process_request(self, request, client_address):
        if not self.connections.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except BaseException:
            self.connections.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            request.settimeout(10)
            with self.context.wrap_socket(request, server_side=True) as tls:
                self.finish_request(tls, client_address)
        except OSError:
            pass  # Disconnects and rejected TLS handshakes carry no user-visible detail.
        finally:
            self.shutdown_request(request)
            self.connections.release()

    def service_actions(self):
        if self.clock() >= self.next_sweep:
            self.next_sweep = self.clock() + 10
            self.ledger.sweep()
            with self.pair_lock:
                if self.challenge and self.clock() >= self.expires:
                    self._clear_code()

    def run_until_stopped(self):
        # Record shutdown even during request thread startup or a sweep.
        # Raising asynchronously there can interrupt cleanup or lose the stop.
        stopping = False

        def stop(*_):
            nonlocal stopping
            stopping = True

        previous = signal.signal(signal.SIGTERM, stop)
        self.timeout = 0.25
        try:
            while not stopping:
                self.handle_request()
                self.service_actions()
        except KeyboardInterrupt:
            pass
        finally:
            signal.signal(signal.SIGTERM, previous)

    def server_close(self):
        super().server_close()
        self.resources.close()
        self._clear_code()


class Handler(BaseHTTPRequestHandler):
    """One bounded message per connection. No paths, bodies or errors are logged."""

    def log_message(self, *args):
        pass

    def send_error(self, code, *args):
        self._respond(400, {"error": "invalid_request"})

    def _respond(self, code, value):
        self.close_connection = True
        data = json.dumps(value, separators=(",", ":"), allow_nan=False).encode()
        self.send_response_only(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(data)
        if code >= 400:
            # An early rejection can race the body already on its way.
            # Drain briefly so a close does not discard the JSON error with a TCP reset.
            self.connection.settimeout(0.05)
            deadline = time.monotonic() + 0.1
            budget = MAX_BODY
            while budget > 0 and time.monotonic() < deadline:
                chunk = self.rfile.read1(min(budget, 65536))
                if not chunk:
                    break
                budget -= len(chunk)

    def _body(self, expected_digest=None):
        lengths = self.headers.get_all("Content-Length", [])
        if self.command != "POST":
            require(not lengths or lengths == ["0"])
            return None
        require(len(lengths) == 1 and re.fullmatch(r"[0-9]{1,12}", lengths[0]))
        length = int(lengths[0])
        require(length <= MAX_BODY, 413)
        require(len(self.headers.get_all("Content-Type", [])) == 1
                and self.headers.get_content_type() == "application/json")
        data = self.rfile.read(length)
        require(len(data) == length)
        if expected_digest is not None:
            require(hashlib.sha256(data).hexdigest() == expected_digest, 401)
        return decode_body(data)

    def _route(self):
        require(self.headers.get_all("Host", []) == [self.server.authority])
        require(not any(key in self.headers for key in
                        ("Transfer-Encoding", "Content-Encoding", "Expect", "Origin")))
        require(len(self.path) <= 200 and re.fullmatch(r"/[A-Za-z0-9/_-]+", self.path)
                and "//" not in self.requestline)
        if self.command == "GET" and self.path == "/health":
            self._body()
            return dict(status="ok", mode=self.server.mode, provider=self.server.provider)
        if self.command == "POST" and self.path == "/v1/pair":
            return self.server.pair(self._body())

        auth = self.headers.get_all("Authorization", [])
        require(len(auth) == 1 and re.fullmatch(r"Bearer [a-zA-Z0-9_-]{43}", auth[0]), 401)
        owner = digest(auth[0][7:])
        ledger = self.server.ledger
        ledger.check(owner)
        service_operation = {
            ("GET", "/v3/service"): "service",
            ("POST", "/v3/credentials"): "set_key",
            ("DELETE", "/v3/credentials"): "delete_key",
            ("POST", "/v3/funding"): "restore_funding",
        }.get((self.command, self.path))
        if service_operation:
            return ledger.request(owner, service_operation, None, self._body())
        dispatch = None
        if ledger.sponsored and "X-Curator-Dispatch" in self.headers:
            values = self.headers.get_all("X-Curator-Dispatch")
            require(len(values) == 1 and re.fullmatch(r"[0-9a-f]{64}:[0-9a-f]{64}", values[0]), 403)
            dispatch = values[0].split(":")
        current = self.path.startswith("/v2/")
        require(not current or self.server.mode == "live", 404)
        proofs = self.headers.get_all("X-Curator-Consent", [])
        consent = proofs[0] if current and len(proofs) == 1 else None
        if self.command == "POST" and self.server.mode == "live" and (
                self.path in ("/v1/jobs", "/v2/jobs") or self.path.endswith("/evidence")):
            # Refuse incompatible media uploads before parsing their payload.
            require(ledger.limits is not None and consent == ledger.limits.consent, 403)
            if ledger.credentials is not None:
                require(ledger.credentials.status()["ready"], 403)
        if self.command == "GET" and self.path in ("/v1/budget", "/v2/budget"):
            return ledger.request(owner, "budget", None, self._body())
        if self.command == "DELETE" and self.path == "/v1/device":
            return ledger.request(owner, "revoke", None, self._body())
        if self.command == "POST" and self.path in ("/v1/jobs", "/v2/jobs"):
            return ledger.request(owner, "create", None, self._body(), consent=consent, dispatch=dispatch)
        match = re.fullmatch(r"/v[12]/jobs/([0-9a-fA-F-]{36})(?:/(action|evidence|export))?", self.path)
        require(match, 404)
        operation = {("GET", None): "get", ("GET", "export"): "export", ("DELETE", None): "delete",
                     ("POST", "evidence"): "evidence", ("POST", "action"): "action"}.get(
                         (self.command, match[2]))
        require(operation, 404)
        return ledger.request(owner, operation, match[1], self._body(), consent=consent, dispatch=dispatch)

    def handle_api(self):
        try:
            result = self._route()
        except Error as exc:
            self._respond(exc.code, {"error": exc.label})
        except Exception:
            self._respond(503, {"error": "unavailable"})
        else:
            # The original v1 client rejects even additive response keys.
            # Negotiate the audit extension on each read, including exports.
            if "model" in result and self.headers.get_all("X-Curator-Settings", []) != ["1"]:
                result = {k: v for k, v in result.items() if k not in ("model", "effort")}
            self._respond(200, result)

    do_GET = do_POST = do_DELETE = handle_api


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--state", type=Path, required=True)
    parser.add_argument("--host", default="127.0.0.1", help="loopback or a specific private IPv4")
    parser.add_argument("--port", type=int, default=8743)
    parser.add_argument("--mode", choices=PROVIDERS, default="fixture")
    parser.add_argument("--qr-file", type=Path)
    parser.add_argument("--job-cents", type=int)
    parser.add_argument("--total-cents", type=int)
    parser.add_argument("--revoke-all", action="store_true", help="offline reset, erases all jobs")
    args = parser.parse_args()
    if args.revoke_all:
        with private_state(args.state):
            if (args.state / "credentials.vault").exists():
                parser.error("Credential-enabled hosts need authenticated credential and device revocation.")
            with closing(database(args.state)) as db, db:
                db.execute("DELETE FROM devices")
        return
    if not args.qr_file and not sys.stdout.isatty():
        parser.error("Use a private terminal or pass --qr-file.")
    if args.mode == "live" and not os.environ.get("OPENAI_API_KEY"):
        parser.error("Live mode needs a server-owned API key.")
    limits = Limits(args.job_cents, args.total_cents) if args.mode == "live" else None
    with Service(args.state, args.host, args.port, args.mode, limits=limits) as server:
        code = server.pairing(args.qr_file)
        if not args.qr_file:
            import qrcode
            symbol = qrcode.QRCode()
            symbol.add_data(json.dumps(code, separators=(",", ":")))
            symbol.make()
            symbol.print_ascii(tty=True)
        del code
        print(f"Weekend Curator ready ({server.provider}). Pair within five minutes.", flush=True)
        server.run_until_stopped()


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit("Server unavailable. Check the private state, QR destination, host and port.")
