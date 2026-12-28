"""Compact the actual SDK thread between review and the requested clip upload."""
import hmac
import json
from pathlib import Path
from unittest import TestCase
from unittest.mock import patch

from backend.review_support import transport
from backend.sdk_smoke import stream
from fixtures.codex_replay import matched


class Compaction(TestCase):
    def test_compact_after_clip_request(self):
        seen = []

        class Handler(transport._Responses):
            def do_POST(self):
                gate = self.server
                if not gate.used:
                    return super().do_POST()
                if (gate.key != "offline" or self.path != "/v1/responses" or seen
                        or not hmac.compare_digest(self.headers.get("Authorization", ""),
                                                   "Bearer " + gate.job["capability"])):
                    self.send_error(403)
                    return
                size = int(self.headers.get("Content-Length", "0"))
                if not 0 < size <= transport.MAX_REQUEST:
                    self.send_error(400)
                    return
                compact = json.loads(self.rfile.read(size))
                seen.append("a010" in json.dumps(compact["input"]))
                body = stream({"summary": "Discarded for recovery test."})
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        command = transport._command

        def child(port, root):
            # Preserve the production sandbox and its per-process root.
            return [*command(port, root)[:-1], str(Path(__file__).with_name("compact_turn.py").resolve())]

        with patch.object(transport, "_command", child), patch.object(transport, "_Responses", Handler):
            result = matched()
        self.assertEqual(seen, [True])
        self.assertEqual(result["turns"], 4)
        self.assertEqual(result["reviewed"], 11)
        self.assertEqual(result["differentPhotos"], [])
        self.assertEqual(result["timedPicks"]["a010"], [2450, 6550])
        self.assertEqual(result["billedUsd"], 0)
