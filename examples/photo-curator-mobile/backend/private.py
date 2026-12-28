"""Private login agent entry point. No QR files, command line secrets or request logs."""
import argparse
import json
import os
from pathlib import Path
import socket
import socketserver
import stat
import subprocess
import sys
import threading

from .server import Service
from .storage import Limits

SOCKET = Path("pair.sock")


def credential(service, account):
    # Never fall back to a login shell, SDK account or another product's entry.
    try:
        result = subprocess.run(
            ["/usr/bin/security", "find-generic-password", "-s", service, "-a", account, "-w",
             str(Path.home() / "Library/Keychains/login.keychain-db")], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, check=True, timeout=8)
        key = result.stdout.decode("ascii").strip()
        if not key or any(c.isspace() for c in key):
            raise ValueError()
        return key
    except (ValueError, OSError, subprocess.SubprocessError):
        raise ValueError("Dedicated credential unavailable") from None


class Issue(socketserver.BaseRequestHandler):
    def handle(self):
        self.request.settimeout(2)
        if self.request.recv(16) == b"issue\n":
            code = self.server.service.pairing()
            self.request.sendall(json.dumps(code, separators=(",", ":")).encode())


class Control(socketserver.UnixStreamServer):
    """The sole operator interface is inside the user's mode-0700 state directory."""

    def __init__(self, service, path):
        path = Path(path)
        info = path.parent.stat()
        if info.st_mode & 0o077 or info.st_uid != os.geteuid():
            raise ValueError("Private control directory required")
        # The service already owns the state's exclusive lock. After a crash
        # only its private stale socket can be replaced.
        if path.exists():
            if not stat.S_ISSOCK(path.lstat().st_mode):
                raise ValueError("Unexpected control path")
            path.unlink()
        super().__init__(str(path), Issue)
        path.chmod(0o600)
        self.service, self.path = service, path
        self.thread = threading.Thread(target=self.serve_forever, args=(0.1,))

    def handle_error(self, *_):
        pass

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, *args):
        self.shutdown()
        self.thread.join()
        self.server_close()
        self.path.unlink(missing_ok=True)


def request_code(path):
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
        client.settimeout(3)
        client.connect(str(path))
        client.sendall(b"issue\n")
        with client.makefile("rb") as reader:
            return json.loads(reader.read(4096))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("run", "pair"))
    parser.add_argument("--state", required=True, type=Path)
    args = parser.parse_args()
    os.umask(0o077)
    os.environ.pop("OPENAI_API_KEY", None)
    # Keep the socket name short even under a long Application Support path.
    os.chdir(args.state)
    if args.command == "pair":
        payload = json.dumps(request_code(SOCKET), separators=(",", ":")).encode()
        subprocess.run([Path(__file__).resolve().parents[1] / "ShowCode"], input=payload, check=True)
        return

    config = json.loads(Path("service.json").read_bytes())
    mode = config["mode"]
    limits = None
    manager = None
    if mode == "live":
        limits = Limits(config["jobCents"], config["totalCents"])
        if "vaultKeyFile" in config:
            from .credentials import CredentialManager, read_private_file
            key_file = Path(config["vaultKeyFile"])
            if not key_file.is_absolute() or Path.cwd() in key_file.resolve().parents:
                raise ValueError("Vault master must be stored separately")
            if ("service" in config) != ("account" in config):
                raise ValueError("Both owner credential references required")
            operator_key = (lambda: credential(config["service"], config["account"])) if "service" in config else None
            manager = CredentialManager(Path.cwd(), read_private_file(key_file, 128).strip(),
                                        default_funding="owner", operator_key=operator_key)
        else:
            os.environ["OPENAI_API_KEY"] = credential(config["service"], config["account"])
    with Service(Path.cwd(), config["host"], config["port"], mode, limits=limits,
                 network=config["network"], credentials=manager) as server, Control(server, SOCKET):
        server.run_until_stopped()


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit("Private service unavailable. Verify the installation and local network.")
