"""Isolated test process using the production thread and a loopback provider."""
import json
from pathlib import Path
import queue
import sys
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from backend.review_support.turn import turn


def compact(thread, raw):
    if not any(request["kind"] == "clip" for request in json.loads(raw)["requests"]):
        return
    # The pinned SDK's compact() returns before completion and gives no turn ID.
    # Observe the actual turn notifications without consuming the SDK's queue.
    events = queue.Queue()
    router = thread._client._router
    dispatch = router.route_notification

    def observe(event):
        dispatch(event)
        events.put(event)

    with patch.object(router, "route_notification", observe):
        thread.compact()
        completed = False
        while True:
            event = events.get(timeout=10)
            if event.method == "item/completed" and event.payload.item.root.type == "contextCompaction":
                completed = True
            if event.method == "thread/compacted":
                completed = True
            if event.method == "turn/completed":
                if not completed or event.payload.turn.status.value != "completed":
                    raise ValueError("Compaction failed")
                return
            if event.method == "error":
                raise ValueError("Compaction refused")


if __name__ == "__main__":
    json.dump(turn(json.load(sys.stdin), after_turn=compact), sys.stdout)
