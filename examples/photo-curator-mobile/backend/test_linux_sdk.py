"""Actual isolated Linux SDK turn with a local synthetic Responses stub, no provider."""
import base64
from io import BytesIO
import json
import sys
import unittest
from unittest.mock import patch

from PIL import Image
from backend.review_support import transport


class LinuxSDK(unittest.TestCase):
    def test_real_sdk_turn_under_kernel_confinement(self):
        image = BytesIO()
        Image.new("RGB", (24, 24), "blue").save(image, "JPEG")
        url = "data:image/jpeg;base64," + base64.b64encode(image.getvalue()).decode()
        spec = {"text": "Identify the synthetic blue sample.",
                "instructions": "Return the requested structured answer only.",
                "images": [url],
                "schema": {"type": "object", "properties": {"answer": {"type": "string"}},
                           "required": ["answer"], "additionalProperties": False}}
        calls = []

        def respond(payload, key, *, guard):
            self.assertEqual(key, "synthetic-local-stub")
            self.assertEqual(payload["model"], transport.MODEL)
            self.assertEqual(payload["reasoning"], {"effort": "medium"})
            self.assertEqual(payload["tools"], [])
            self.assertFalse(payload["store"])
            self.assertEqual(payload["input"][0]["content"][1]["image_url"], url)
            with guard():
                calls.append(True)
            item = {"id": "msg_fixture", "type": "message", "role": "assistant", "status": "completed",
                    "content": [{"type": "output_text", "text": '{"answer":"blue"}', "annotations": []}]}
            usage = {"input_tokens": 100, "input_tokens_details": {"cached_tokens": 40},
                     "output_tokens": 20, "output_tokens_details": {"reasoning_tokens": 0}, "total_tokens": 120}
            events = [
                {"type": "response.created", "response": {"id": "resp_fixture", "status": "in_progress"}},
                {"type": "response.output_item.done", "index": 0, "item": item},
                {"type": "response.completed",
                 "response": {"id": "resp_fixture", "status": "completed", "output": [item], "usage": usage}},
            ]
            return "".join(f"event: {e['type']}\ndata: {json.dumps(e)}\n\n" for e in events).encode()

        with patch.object(transport, "_send", respond):
            raw, input_tokens, cached, output_tokens, writes, long_writes = transport.run_turn(
                spec, "synthetic-local-stub")
        self.assertEqual(calls, [True])
        self.assertEqual(json.loads(raw), {"answer": "blue"})
        self.assertEqual((input_tokens, cached, output_tokens, writes, long_writes), (100, 40, 20, 0, 0))


# Mac native acceptance exercises the SDK separately. Do not report a Linux
# test pass or skipped fake result on that host; the verification image is
# required to execute this test on the real Linux kernel.
if sys.platform != "linux":
    del LinuxSDK
