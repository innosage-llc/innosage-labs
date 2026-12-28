"""Loopback-only XCTest companion with a scripted provider and the real SDK."""
from contextlib import ExitStack
from pathlib import Path
import selectors
import signal
import sys
import threading

from backend.server import Service
from backend.storage import Limits
from backend.reviewer import review
from .focus import stub
from .moonrise import make
from .trial import OfflineOnly


def main(root, controls=False):
    sys.addaudithook(OfflineOnly())
    make(root / "prints")
    done = threading.Event()
    signal.signal(signal.SIGTERM, lambda *_: done.set())
    with stub(), ExitStack() as stack, selectors.DefaultSelector() as events:
        def start(name, reviewer, limits, filename):
            service = stack.enter_context(Service(root / name, "127.0.0.1", 0, "live",
                                                  reviewer=reviewer, limits=limits))
            events.register(service, selectors.EVENT_READ)
            service.pairing(root / filename)

        if controls:
            # Simulate an old service without /budget and a different service
            # with the final reservation in flight. Neither has a provider.
            from backend.test_recovery import more

            def held(**params):
                if len(params["assets"]) == 1:
                    done.wait(180)
                    raise TimeoutError()
                response = more("audio", asset="a006", startMs=0, endMs=1000)
                response["requests"].extend(more()["requests"])
                return response

            start("legacy", held, None, "legacy.json")
            start("hold", held, Limits(60, 60), "hold.json")
        start("service", review, Limits(100, 500), "pair.json")
        while not done.is_set():
            for key, _ in events.select(.25):
                key.fileobj.handle_request()


if __name__ == "__main__":
    main(Path(sys.argv[1]), "--controls" in sys.argv)
