"""Bounded transport between the private App Server and OpenAI Responses."""

from contextlib import contextmanager, nullcontext
import hmac
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import secrets
import signal
import subprocess
import sys
import tempfile
import threading

MODEL = "gpt-6-luna"
EFFORT = "medium"
OUTPUT_LIMIT = 8192
DEADLINE = 90
MAX_REQUEST = 48 * 1024 * 1024
MAX_RESPONSE = 2 * 1024 * 1024


class ModelUnavailable(RuntimeError):
    """Provider rejected the configured account, model or request settings."""


def _send(payload, key, *, guard=nullcontext):
    """The sole provider call. No redirects, environment proxies or automatic retries."""
    connection = http.client.HTTPSConnection("api.openai.com", timeout=55)
    try:
        body = json.dumps(payload).encode()
        connection.connect()
        connection.sock.settimeout(10)
        with guard():
            connection.request(
                "POST", "/v1/responses", body,
                {"Authorization": "Bearer " + key, "Content-Type": "application/json"},
            )
        connection.sock.settimeout(55)
        response = connection.getresponse()
        if response.status in (400, 401, 403, 404, 422):
            raise ModelUnavailable()
        if response.status != 200 or response.headers.get_content_type() != "text/event-stream":
            raise RuntimeError("OpenAI refused the request")
        body = response.read(MAX_RESPONSE + 1)
        if len(body) > MAX_RESPONSE:
            raise RuntimeError("Response too large")
        return body
    finally:
        connection.close()


def _payload(job, request):
    """Check the actual SDK submission. Keep local paths, metadata and tools local."""
    # Luna's App Server can add developer `additional_tools` records without
    # message content. Neither these records nor any tool definitions leave here.
    messages = [msg for msg in request["input"] if msg.get("type", "message") == "message"]
    instructions = [part.get("text") for msg in messages if msg.get("role") == "developer"
                    for part in msg["content"]]
    if (request["model"] != MODEL or request["reasoning"]["effort"] != EFFORT
            or job["instructions"] not in instructions
            or request["text"]["format"]["schema"] != job["schema"]):
        raise ValueError("Unexpected review protocol")
    content = [
        part for message in messages if message.get("role") == "user"
        for part in message["content"]
    ]
    images = [part["image_url"] for part in content if part["type"] == "input_image"]
    texts = [part["text"] for part in content if part["type"] == "input_text"]
    if images != job["images"] or job["text"] not in texts:
        raise ValueError("Incomplete SDK input")
    # Explicit allowlist, independent of any new tools or context the CLI may add.
    parts = [{"type": "input_text", "text": job["text"]}]
    parts.extend({"type": "input_image", "image_url": url} for url in images)
    return {
        "model": MODEL, "store": False, "stream": True, "service_tier": "default",
        "instructions": job["instructions"],
        "input": [{"role": "user", "content": parts}],
        "text": {"format": {"type": "json_schema", "name": "curation",
                            "strict": True, "schema": job["schema"]}},
        "max_output_tokens": OUTPUT_LIMIT, "reasoning": {"effort": EFFORT},
        "tools": [], "tool_choice": "none",
    }


def _messages(raw):
    """Only pass complete assistant messages to Codex. Never dispatch a tool call."""
    accepted = bytearray()
    message = None
    completed = False
    for line in raw.splitlines():
        if not line.startswith(b"data:"):
            continue
        data = line[5:].strip()
        if data == b"[DONE]":
            break
        event = json.loads(data)
        kind = event["type"]
        if completed or kind in ("response.failed", "error", "response.incomplete"):
            raise ValueError("Unexpected stream termination")
        if kind == "response.output_item.done":
            item = event["item"]
            if item["type"] == "reasoning":
                continue
            if (message is not None or item["type"] != "message" or item["role"] != "assistant"
                    or item["status"] != "completed" or len(item["content"]) != 1
                    or item["content"][0]["type"] != "output_text"):
                raise ValueError("Expected one complete text message")
            message = item
        elif kind == "response.completed":
            response = event["response"]
            output = [part for part in response["output"] if part["type"] != "reasoning"]
            if (response["status"] != "completed" or not response["usage"]
                    or message is None or output != [message]):
                raise ValueError("Incomplete response")
            completed = True
        elif kind != "response.created":
            continue
        accepted.extend(f"event: {kind}\ndata: {json.dumps(event)}\n\n".encode())
    if not completed:
        raise ValueError("Missing or ambiguous response")
    return bytes(accepted)


class RejectedResponse(RuntimeError):
    def __init__(self, counts):
        super().__init__("Rejected provider response")
        self.counts = counts


class InvalidMetering(ValueError):
    """Provider supplied explicitly inconsistent metering counts."""


def _completed_counts(raw):
    # An explicit refusal has no valid verdict, but may include final usage.
    # Never relay its text or accept conflicting / partial totals.
    events = [json.loads(line[5:]) for line in raw.splitlines()
              if line.startswith(b"data:") and line[5:].strip() != b"[DONE]"]
    completed, = [e["response"] for e in events if e["type"] == "response.completed"]
    if completed["status"] != "completed" or events[-1]["type"] != "response.completed":
        return None
    usage = completed["usage"]
    details = usage["input_tokens_details"]
    writes = details.get("cache_write_tokens", 0)
    periods = details.get("cache_write_tokens_details")
    long_writes = 0
    if periods is not None:
        short, long_writes = periods["ttl_30m_tokens"], periods["ttl_12h_tokens"]
        if (type(short) is not int or type(long_writes) is not int or type(writes) is not int
                or short < 0 or long_writes < 0 or short + long_writes != writes):
            raise InvalidMetering("Inconsistent cache accounting")
    return usage["input_tokens"], details["cached_tokens"], usage["output_tokens"], writes, long_writes


class _Gate(ThreadingHTTPServer):
    """One authenticated call per turn. Only the parent holds the real key."""

    def __init__(self, spec, key, guard=nullcontext):
        super().__init__(("127.0.0.1", 0), _Responses)
        self.job = dict(spec, model=MODEL, effort=EFFORT, capability=secrets.token_hex(32), port=self.server_port)
        self.unavailable = False
        self.counts = None
        self.key = key
        self.guard = guard
        self.rejected_counts = None
        self.metering_hold = False
        self.used = False
        self.lock = threading.Lock()
        self.expired = threading.Event()

    @contextmanager
    def permission(self):
        with self.guard():
            if self.expired.is_set():
                raise ValueError("Expired review")
            yield

    def claim(self, auth):
        with self.lock:
            if (self.used or self.expired.is_set()
                    or not hmac.compare_digest(auth, "Bearer " + self.job["capability"])):
                return False
            self.used = True
            return True

    def handle_error(self, request, client_address):
        # Even a malformed request must not write media or exception details to logs.
        pass


class _Responses(BaseHTTPRequestHandler):
    timeout = 5

    def log_message(self, *args):
        pass

    def do_POST(self):
        gate = self.server
        size = int(self.headers.get("Content-Length", "0"))
        auth = self.headers.get("Authorization", "")
        if self.path != "/v1/responses" or not 0 < size <= MAX_REQUEST or not gate.claim(auth):
            self.send_error(403)
            return
        try:
            request = json.loads(self.rfile.read(size))
            payload = _payload(gate.job, request)
            # No contact after a withdrawal during preparation. Recheck under
            # the same lock at the actual socket write after the TLS handshake.
            with gate.permission():
                pass
            raw = _send(payload, gate.key, guard=gate.permission)
            try:
                body = _messages(raw)
                gate.counts = _completed_counts(raw)
            except Exception:
                gate.rejected_counts = _completed_counts(raw)
                raise
        except InvalidMetering:
            gate.metering_hold = True
            self.send_error(400)
            return
        except ModelUnavailable:
            gate.unavailable = True
            self.send_error(400)
            return
        except Exception:
            self.send_error(400)
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def _command(port, root):
    script = Path(__file__).with_name("turn.py").resolve()
    argv = [sys.executable, "-I", "-B", str(script)]
    if sys.platform == "darwin":
        # Even SDK descendants can only connect to this loopback gate.
        policy = ('(version 1)(allow default)(deny network*)'
                  f'(allow network-outbound (remote ip "localhost:{port}"))')
        return ["/usr/bin/sandbox-exec", "-p", policy, *argv]
    if sys.platform == "linux":
        helper = script.with_name("linux_sandbox.py")
        return [sys.executable, "-I", "-B", str(helper), root, str(port), str(script)]
    raise RuntimeError("Unsupported SDK confinement platform")


def run_turn(spec, key, *, guard=nullcontext):
    """A clean process is necessary because CodexConfig.env overlays os.environ."""
    if any(Path("/etc/codex", name).exists()
           for name in ("config.toml", "managed_config.toml", "requirements.toml")):
        raise RuntimeError("Use an isolated host without managed Codex settings")
    with tempfile.TemporaryDirectory(prefix="curator-") as root, \
            _Gate(spec, key, guard) as gate:
        # All non-loopback proxy requests fail locally. API egress belongs to _send.
        env = dict(HOME=root, CODEX_HOME=root, TMPDIR=root, PATH="/usr/bin:/bin",
                   NO_PROXY="127.0.0.1", ALL_PROXY=f"http://127.0.0.1:{gate.server_port}")
        server = threading.Thread(target=gate.serve_forever, args=(0.05,), daemon=True)
        server.start()
        try:
            with subprocess.Popen(
                _command(gate.server_port, root), start_new_session=True,
                cwd=root, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
            ) as process:
                try:
                    output, _ = process.communicate(json.dumps(gate.job).encode(), timeout=DEADLINE)
                except BaseException:
                    os.killpg(process.pid, signal.SIGKILL)
                    raise
                if gate.metering_hold:
                    raise InvalidMetering("Inconsistent provider metering")
                if gate.unavailable:
                    raise ModelUnavailable()
                if gate.rejected_counts is not None:
                    raise RejectedResponse(gate.rejected_counts)
                if process.returncode or not gate.used or gate.counts is None:
                    if gate.counts is not None:
                        raise RejectedResponse(gate.counts)
                    raise RuntimeError("Codex review failed")
                reply, *observed = json.loads(output)
                if tuple(observed) != gate.counts[:3]:
                    raise RejectedResponse(gate.counts)
                return reply, *gate.counts
        finally:
            gate.expired.set()
            gate.shutdown()
            server.join()
