"""Optional, single-turn Codex review using the user's existing ChatGPT login."""
import json
import os
from pathlib import Path
import selectors
import signal
import subprocess
import tempfile
import time

from decisions import MODELS, PROMPTS, WHY, compact
from sources import Stop, require


SCHEMA = {
    "type": "object", "additionalProperties": False,
    "properties": {
        "kind": {"type": "string", "enum": ["unrelated", "hint", "timing", "rollout", "ambiguous"]},
        "pick": {"type": "integer", "enum": list(range(-1, 6))},
        "zh": {"type": "string"},
        "why": {"type": "string", "enum": ["", *WHY]},
    },
    "required": ["kind", "pick", "zh", "why"],
}
DISABLED = ("apps", "plugins", "hooks", "memories", "shell_tool", "shell_snapshot",
            "in_app_browser", "view_image", "image_generation", "multi_agent", "multi_agent_v2")


def command(schema):
    return ["codex", "exec", "--model", MODELS["astra"], "--ephemeral", "--json",
            "--ignore-user-config", "--strict-config", "--skip-git-repo-check",
            "--sandbox", "read-only", "--output-schema", str(schema),
            "-c", "model_reasoning_effort=low", "-c", "web_search=disabled",
            "-c", "project_doc_max_bytes=0", "-c", "skills.include_instructions=false",
            "-c", "skills.bundled.enabled=false", "-c", "skills.max_context_tokens=1",
            *(arg for feature in DISABLED for arg in ("--disable", feature)), "-"]


def exchange(cmd, cwd, env, prompt, timeout):
    """Bound the event stream and stop on a tool, reconnect notice or second turn."""
    until = time.monotonic() + timeout
    process = subprocess.Popen(cmd, cwd=cwd, env=env, start_new_session=True,
                               stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                               stderr=subprocess.DEVNULL)
    try:
        process.stdin.write(prompt)
        process.stdin.close()
        with selectors.DefaultSelector() as wait:
            wait.register(process.stdout, selectors.EVENT_READ)
            buf = b""
            remaining = 65536
            while True:
                require(wait.select(max(0, until - time.monotonic())), "review_timeout")
                chunk = os.read(process.stdout.fileno(), 4096)
                if not chunk:
                    break
                remaining -= len(chunk)
                require(remaining >= 0, "review_stream_limit")
                buf += chunk
                while b"\n" in buf:
                    line, buf = buf.split(b"\n", 1)
                    yield json.loads(line)
            require(not buf.strip() and process.wait(max(0, until - time.monotonic())) == 0,
                    "review_failed")
    finally:
        if process.poll() is None:
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            process.wait()
        process.stdin.close()
        process.stdout.close()


def decoded(events):
    started = False
    answer = usage = None
    for event in events:
        kind = event["type"]
        if kind == "thread.started" and not started:
            continue
        if kind == "turn.started" and not started:
            started = True
        elif kind == "item.completed" and started and usage is None:
            item = event["item"]
            require(item["type"] == "agent_message" and answer is None, "unexpected_item")
            answer = item["text"]
        elif kind == "turn.completed" and answer and usage is None:
            u = event["usage"]
            usage = u["input_tokens"], u["cached_input_tokens"], u["output_tokens"]
        else:
            raise Stop("unexpected_event")
    require(usage and all(type(x) is int and x >= 0 for x in usage) and
            usage[0] >= usage[1] and usage[0] and usage[2], "missing_usage")
    return answer, usage


def codex_review(prompt):
    # Keep the existing login location. Never forward API keys, session addresses,
    # tool credentials, alternate endpoints, or workspace paths from the parent.
    env = {k: os.environ[k] for k in ("HOME", "PATH", "CODEX_HOME", "LANG") if k in os.environ}
    with tempfile.TemporaryDirectory(prefix="public-check-") as work:
        status = subprocess.run(["codex", "login", "status"], cwd=work, env=env,
                                timeout=5, stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        require(status.returncode == 0 and b"Logged in using ChatGPT" in status.stdout,
                "subscription_unavailable")
        schema = Path(work) / "answer.json"
        schema.write_text(compact(SCHEMA), encoding="utf8")
        events = exchange(command(schema), work, env, prompt, 35)
        try:
            return decoded(events)
        finally:
            events.close()


class Native:
    """Astra only. The existing scheduled agent handles routine output."""

    def __init__(self, ledger, invoke=codex_review):
        self.ledger, self.invoke = ledger, invoke

    def available(self):
        if not self.ledger.cfg["allow_native_review"] or self.ledger.row["spent"]["astra"]:
            return False
        if any(r.get("review_blocked") for r in self.ledger.rows.values()):
            return False
        try:
            self.ledger.can_spend(calls=1, astra=1, **self.ledger.cfg["native_reserve"])
        except Stop as exc:
            if exc.reason != "budget_exhausted":
                raise
            return False
        return True

    def call(self, role, packet):
        require(role == "astra" and self.available(), "native_budget")
        payload = (PROMPTS["astra"] + "\n" + compact(packet)).encode()
        require(len(payload) <= 3600, "packet_limit")
        reserve = self.ledger.cfg["native_reserve"]
        # A crash or unknown usage suspends further discretionary calls for the day.
        self.ledger.row["review_blocked"] = True
        self.ledger.spend(calls=1, astra=1, **reserve)
        text, usage = self.invoke(payload)
        self.ledger.meter(*usage)
        if usage[0] <= reserve["input"] and usage[2] <= reserve["output"]:
            self.ledger.row["review_blocked"] = False
            self.ledger.save()
        require(len(text.encode()) <= 512, "review_size")
        answer = json.loads(text)
        require(isinstance(answer, dict) and set(answer) == set(SCHEMA["required"]), "model_format")
        return answer
