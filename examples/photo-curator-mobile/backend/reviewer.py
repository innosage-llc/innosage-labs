"""Live v1 reviewer. Only call after reserving a paid attempt in durable state."""
from contextlib import nullcontext
import os
from pathlib import Path
import time

from .review_support import answer
from .review_support.evidence import prepare
from .review_support.transport import OUTPUT_LIMIT, RejectedResponse, run_turn

SKILL = Path(__file__).with_name("review_support") / "SKILL.md"
# GPT-5.4 mini, standard service USD per million tokens. See REVIEWER.md.
RATES = {"input": 0.75, "cached": 0.075, "output": 4.50}


def _usage(received, cached, generated, started):
    if (any(type(x) is not int for x in (received, cached, generated))
            or not 0 <= cached <= received or received < 1 or not 1 <= generated <= OUTPUT_LIMIT):
        raise ValueError("Invalid usage")
    usd = ((received - cached) * RATES["input"] + cached * RATES["cached"]
           + generated * RATES["output"]) / 1_000_000
    return dict(input=received, output=generated, usd=round(usd, 10),
                elapsedMs=(time.monotonic_ns() - started) // 1_000_000)


class ReviewError(RuntimeError):
    """An invalid verdict may still have measured usage."""

    def __init__(self, message, usage=None):
        super().__init__(message)
        self.usage = usage


def review(*, assets, evidence, instruction, previous, remaining, guard=nullcontext):
    """Review one authorized batch in a new thread, without retries or fallback."""
    started = time.monotonic_ns()
    key = os.environ.get("OPENAI_API_KEY", "").strip()
    if not key:
        raise ReviewError("Server OpenAI API key required")
    try:
        text, images = prepare(assets, evidence, instruction, previous, remaining)
        spec = dict(text=text, images=images, schema=answer.schema(assets, evidence),
                    instructions=SKILL.read_text(encoding="utf-8").strip())
    except Exception:
        raise ReviewError("Invalid or incomplete review evidence") from None
    try:
        raw, received, cached, generated = run_turn(spec, key, guard=guard)
        usage = _usage(received, cached, generated, started)
    except RejectedResponse as rejected:
        try:
            usage = _usage(*rejected.counts, started)
        except (TypeError, ValueError):
            usage = None
        raise ReviewError("Rejected provider response", usage) from None
    except Exception:
        raise ReviewError("Codex unavailable or incomplete. Usage may be unknown.") from None
    try:
        return answer.validate(raw, assets, evidence, remaining, usage)
    except Exception:
        raise ReviewError("Rejected unverified Codex answer", usage) from None
