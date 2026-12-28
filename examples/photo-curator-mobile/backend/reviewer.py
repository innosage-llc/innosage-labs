"""Live v1 reviewer. Only call after reserving a paid attempt in durable state."""
from contextlib import nullcontext
import os
from pathlib import Path
import time

from .review_support import answer
from .review_support.evidence import prepare
from .review_support.transport import OUTPUT_LIMIT, InvalidMetering, ModelUnavailable, RejectedResponse, run_turn

SKILL = Path(__file__).with_name("review_support") / "SKILL.md"
# GPT-6 Luna, Standard service USD per million tokens. See REVIEWER.md.
RATES = {"input": .10, "cached": .01, "write": .125, "write12h": .25, "output": .50}


def _usage(received, cached, generated, writes=0, long_writes=0, *, started):
    if (any(type(x) is not int for x in (received, cached, generated, writes, long_writes))
            or not 0 <= long_writes <= writes or not 0 <= cached <= received - writes
            or received < 1 or generated < 0):
        raise ValueError("Invalid usage")
    inputs = ((received - cached - writes) * RATES["input"] + cached * RATES["cached"]
              + (writes - long_writes) * RATES["write"] + long_writes * RATES["write12h"])
    large = received > 272_000
    usd = (inputs * (2 if large else 1) + generated * RATES["output"] * (1.5 if large else 1)) / 1_000_000
    return dict(input=received, output=generated, usd=round(usd, 10),
                elapsedMs=(time.monotonic_ns() - started) // 1_000_000)


class ReviewError(RuntimeError):
    """An invalid verdict may still have measured usage."""

    def __init__(self, message, usage=None, *, metering_hold=False):
        super().__init__(message)
        self.usage = usage
        self.metering_hold = metering_hold


def review(*, assets, evidence, instruction, previous, remaining, targets=None, guard=nullcontext):
    """Review one authorized batch in a new thread, without retries or fallback."""
    key = os.environ.get("OPENAI_API_KEY", "").strip()
    if not key:
        raise ReviewError("Server OpenAI API key required")
    return review_with_key(key, assets=assets, evidence=evidence, instruction=instruction,
                           previous=previous, remaining=remaining, targets=targets, guard=guard)


def review_with_key(key, *, assets, evidence, instruction, previous, remaining, targets=None, guard=nullcontext):
    """Explicit scoped key; never install it in process or child environments."""
    started = time.monotonic_ns()
    try:
        text, images = prepare(assets, evidence, instruction, previous, remaining, targets)
        spec = dict(text=text, images=images, schema=answer.schema(assets, evidence),
                    instructions=SKILL.read_text(encoding="utf-8").strip())
    except Exception:
        raise ReviewError("Invalid or incomplete review evidence") from None
    try:
        raw, *counts = run_turn(spec, key, guard=guard)
        try:
            usage = _usage(*counts, started=started)
        except (TypeError, ValueError, OverflowError):
            raise ReviewError("Inconsistent provider metering", metering_hold=True) from None
        if usage["input"] > 1_050_000 or usage["output"] > OUTPUT_LIMIT or usage["usd"] > .54:
            raise ReviewError("Provider metering exceeded reservation", usage, metering_hold=True)
    except ReviewError:
        raise
    except InvalidMetering:
        raise ReviewError("Inconsistent provider metering", metering_hold=True) from None
    except ModelUnavailable:
        raise
    except RejectedResponse as rejected:
        try:
            usage = _usage(*rejected.counts, started=started)
        except (TypeError, ValueError, OverflowError):
            raise ReviewError("Inconsistent provider metering", metering_hold=True) from None
        raise ReviewError("Rejected provider response", usage, metering_hold=(
            usage["input"] > 1_050_000 or usage["output"] > OUTPUT_LIMIT or usage["usd"] > .54)) from None
    except Exception:
        raise ReviewError("Codex unavailable or incomplete. Usage may be unknown.") from None
    try:
        return answer.validate(raw, assets, evidence, remaining, usage)
    except Exception:
        raise ReviewError("Rejected unverified Codex answer", usage) from None
