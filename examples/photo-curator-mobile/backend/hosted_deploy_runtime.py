"""Fixed opaque TCP relay and fresh-start gate; no credentials or provider HTTP parsing."""
import argparse
import ipaddress
import json
import os
from pathlib import Path
import secrets
import selectors
import socket
import socketserver
import stat
import threading
import time


def hold_until_verified(marker: Path, label: str):
    # Fresh challenge on EVERY process start, including same namespace/container.
    nonce = secrets.token_hex(32)
    namespace = os.stat("/proc/self/ns/net").st_ino
    expected = {"service": label, "challenge": nonce, "namespace": namespace}
    print(json.dumps(expected, sort_keys=True), flush=True)
    while True:
        try:
            info = marker.lstat()
            if not stat.S_ISREG(info.st_mode) or info.st_size > 1024:
                raise ValueError("invalid marker")
            if json.loads(marker.read_text()) == expected:
                return
        except (OSError, ValueError):
            pass
        time.sleep(1)


PROVIDER = "api.openai.com"


def target_record(cohort, slot, address, verified_at, expires):
    if cohort not in ("synthetic", "testers") or slot not in ("a", "b", "c"):
        raise ValueError("invalid relay identity")
    if not isinstance(address, str):
        raise ValueError("IPv4 text required")
    ip = ipaddress.IPv4Address(address)
    if not ip.is_global or ip.is_multicast or ip.is_reserved or str(ip) != address:
        raise ValueError("public IPv4 required")
    if type(verified_at) is not int or type(expires) is not int or verified_at <= 0 or not 0 < expires - verified_at <= 86400:
        raise ValueError("bounded provider TTL required")
    return {**({"profile": "synthetic-v2"} if cohort == "synthetic" else {}),
            "provider": PROVIDER, "cohort": cohort, "slot": slot, "ipv4": str(ip),
            "verifiedAt": verified_at, "expires": expires}


def read_target(path, cohort, slot, now=None):
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as file:
            info = os.fstat(file.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_size > 1024 or info.st_mode & 0o022:
                return None
            record = json.loads(file.read(1025))
        expected = target_record(cohort, slot, record["ipv4"], record["verifiedAt"], record["expires"])
        now = time.time() if now is None else now
        if record == expected and record["verifiedAt"] <= now < record["expires"]:
            return record["ipv4"], 443
    except (OSError, ValueError, KeyError, TypeError):
        pass
    return None


def bridge(left, right, allowed=None):
    """Bounded buffered opaque bytes; never decode or log TLS/application payload."""
    left.settimeout(10)
    right.settimeout(10)
    with selectors.DefaultSelector() as selector:
        selector.register(left, selectors.EVENT_READ, right)
        selector.register(right, selectors.EVENT_READ, left)
        deadline = time.monotonic() + 300
        idle = time.monotonic() + 120
        while time.monotonic() < min(deadline, idle):
            if allowed is not None and not allowed():
                return
            timeout = min(deadline, idle) - time.monotonic()
            events = selector.select(timeout=max(0, min(timeout, 1 if allowed is not None else 120)))
            if not events:
                continue
            if allowed is not None and not allowed():
                return
            idle = time.monotonic() + 120
            for event, _ in events:
                data = event.fileobj.recv(65536)
                if not data:
                    # Respect half-close without dropping the opposite direction.
                    selector.unregister(event.fileobj)
                    event.data.shutdown(socket.SHUT_WR)
                    if not selector.get_map():
                        return
                else:
                    event.data.sendall(data)


class FixedRelay(socketserver.ThreadingTCPServer):
    daemon_threads = True
    allow_reuse_address = True
    request_queue_size = 32

    def __init__(self, host, port, allowed_source, target, target_port, target_expiry=None, *, target_file=None, cohort=None, slot=None):
        self.allowed_source = str(ipaddress.IPv4Address(allowed_source))
        self.target_file = target_file
        self.cohort, self.slot = cohort, slot
        if target_file is not None:
            if target is not None or target_port != 443 or target_expiry is not None or cohort not in ("synthetic", "testers") or slot not in ("a", "b", "c"):
                raise ValueError("invalid dynamic relay configuration")
            self.target = None
        else:
            self.target = (str(ipaddress.IPv4Address(target)), target_port)
        self.target_expiry = target_expiry
        self.capacity = threading.BoundedSemaphore(32)
        super().__init__((str(ipaddress.IPv4Address(host)), port), RelayHandler)

    def verify_request(self, request, address):
        return address[0] == self.allowed_source and self.destination_current()

    def destination_current(self):
        return self.current_target() is not None

    def current_target(self):
        if self.target_file is not None:
            return read_target(self.target_file, self.cohort, self.slot)
        if self.target_expiry is None or time.time() < self.target_expiry:
            return self.target
        return None

    def process_request(self, request, client_address):
        if not self.capacity.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except Exception:
            self.capacity.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.capacity.release()

    def handle_error(self, request, client_address):
        pass  # no peer address, body or traceback in logs


class RelayHandler(socketserver.BaseRequestHandler):
    def handle(self):
        target = self.server.current_target()
        if target is None:
            return
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as upstream:
            upstream.settimeout(10)
            upstream.connect(target)
            check = (lambda: self.server.current_target() == target) if self.server.target_file is not None else None
            bridge(self.request, upstream, check)


def main():
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="command", required=True)
    guard = sub.add_parser("guard")
    guard.add_argument("--marker", type=Path, required=True)
    guard.add_argument("--label", required=True)
    guard.add_argument("exec", nargs=argparse.REMAINDER)
    relay = sub.add_parser("relay")
    relay.add_argument("--host", required=True)
    relay.add_argument("--port", type=int, required=True)
    relay.add_argument("--source", required=True)
    group = relay.add_mutually_exclusive_group(required=True)
    group.add_argument("--target")
    group.add_argument("--target-file", type=Path)
    relay.add_argument("--cohort")
    relay.add_argument("--slot")
    relay.add_argument("--target-port", type=int, required=True)
    relay.add_argument("--target-expiry", type=int)
    args = parser.parse_args()
    if args.command == "guard":
        if len(args.exec) < 2 or args.exec[0] != "--":
            parser.error("explicit command required")
        hold_until_verified(args.marker, args.label)
        os.execvp(args.exec[1], args.exec[1:])
    else:
        with FixedRelay(args.host, args.port, args.source, args.target, args.target_port, args.target_expiry,
                        target_file=args.target_file, cohort=args.cohort, slot=args.slot) as service:
            service.serve_forever()


if __name__ == "__main__":
    main()
