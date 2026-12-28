"""Loopback-only XCTest companion with a scripted provider and the real SDK."""
from contextlib import ExitStack
from pathlib import Path
import selectors
import signal
import sys
import threading

from backend.protocol import Error
from backend.server import Handler, Service
from backend.storage import Limits
from backend.reviewer import review
from .focus import stub
from .moonrise import make
from .trial import OfflineOnly


class Legacy(Handler):
    """Old loopback host. It may have v1 limits but has no consent protocol."""

    def _route(self):
        if self.path.startswith("/v2/"):
            raise Error(404)
        if self.command == "POST" and self.path == "/v1/jobs":
            # Seed a review as the earlier phone did, with no negotiation.
            self.path = "/v2/jobs"
            self.headers["X-Curator-Consent"] = self.server.ledger.limits.consent
        return super()._route()


def main(root, controls=False):
    sys.addaudithook(OfflineOnly())
    make(root / "prints")
    done = threading.Event()
    signal.signal(signal.SIGTERM, lambda *_: done.set())
    with stub(), ExitStack() as stack, selectors.DefaultSelector() as events:
        def start(name, reviewer, limits, filename):
            service = stack.enter_context(Service(root / name, "127.0.0.1", 0, "live",
                                                  reviewer=reviewer, limits=limits))
            if name.startswith("legacy"):
                service.RequestHandlerClass = Legacy
            events.register(service, selectors.EVENT_READ)
            service.pairing(root / filename)

        if controls:
            # Old hosts and a service with the final reservation in flight.
            # None of these has a provider.
            from backend.test_recovery import final, more

            def held(**params):
                if len(params["assets"]) == 1:
                    done.wait(180)
                    raise TimeoutError()
                response = more("audio", asset="a006", startMs=0, endMs=1000)
                response["requests"].extend(more()["requests"])
                return response

            start("legacy", held, Limits(60, 60), "legacy.json")
            start("legacy-fresh", held, Limits(60, 60), "legacy-fresh.json")
            start("hold", held, Limits(60, 60), "hold.json")
            start("interrupted", final, Limits(54, 54), "interrupted.json")
        start("service", review, Limits(100, 500), "pair.json")
        while not done.is_set():
            for key, _ in events.select(.25):
                key.fileobj.handle_request()


if __name__ == "__main__":
    main(Path(sys.argv[1]), "--controls" in sys.argv)
