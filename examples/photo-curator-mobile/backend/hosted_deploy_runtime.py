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


def bridge(left, right):
    """Bounded buffered opaque bytes; never decode or log TLS/application payload."""
    left.settimeout(10)
    right.settimeout(10)
    with selectors.DefaultSelector() as selector:
        selector.register(left, selectors.EVENT_READ, right)
        selector.register(right, selectors.EVENT_READ, left)
        deadline = time.monotonic() + 300
        while time.monotonic() < deadline:
            events = selector.select(timeout=min(120, max(0, deadline - time.monotonic())))
            if not events:
                return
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

    def __init__(self, host, port, allowed_source, target, target_port, target_expiry=None):
        self.allowed_source = str(ipaddress.IPv4Address(allowed_source))
        self.target = (str(ipaddress.IPv4Address(target)), target_port)
        self.target_expiry = target_expiry
        self.capacity = threading.BoundedSemaphore(32)
        super().__init__((str(ipaddress.IPv4Address(host)), port), RelayHandler)

    def verify_request(self, request, address):
        return address[0] == self.allowed_source and self.destination_current()

    def destination_current(self):
        return self.target_expiry is None or time.time() < self.target_expiry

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
        if not self.server.destination_current():
            return
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as upstream:
            upstream.settimeout(10)
            upstream.connect(self.server.target)
            bridge(self.request, upstream)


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
    relay.add_argument("--target", required=True)
    relay.add_argument("--target-port", type=int, required=True)
    relay.add_argument("--target-expiry", type=int)
    args = parser.parse_args()
    if args.command == "guard":
        if len(args.exec) < 2 or args.exec[0] != "--":
            parser.error("explicit command required")
        hold_until_verified(args.marker, args.label)
        os.execvp(args.exec[1], args.exec[1:])
    else:
        with FixedRelay(args.host, args.port, args.source, args.target, args.target_port, args.target_expiry) as service:
            service.serve_forever()


if __name__ == "__main__":
    main()
