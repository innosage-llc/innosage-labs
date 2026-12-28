"""Loopback-only XCTest companion with a scripted provider and the real SDK."""
from pathlib import Path
import signal
import sys
import threading

from backend.server import Service
from backend.storage import Limits
from backend.reviewer import review
from .focus import stub
from .moonrise import make
from .trial import OfflineOnly


def main(root):
    sys.addaudithook(OfflineOnly())
    make(root / "prints")
    done = threading.Event()
    signal.signal(signal.SIGTERM, lambda *_: done.set())
    with stub(), Service(root / "service", "127.0.0.1", 0, "live", reviewer=review, limits=Limits(100, 500)) as server:
        server.pairing(root / "pair.json")
        server.timeout = .25
        while not done.is_set():
            server.handle_request()


if __name__ == "__main__":
    main(Path(sys.argv[1]))
