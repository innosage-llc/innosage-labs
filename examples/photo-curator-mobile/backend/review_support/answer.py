"""Constrain generation, then independently check the reply against the batch."""
import re
from typing import Literal

from pydantic import BaseModel, ConfigDict

from .. import protocol as v1


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)


class Highlight(Strict):
    source: str
    kind: Literal["expression", "interaction", "memory", "scenery", "action"]
    timesMs: list[int]
    phases: list[str]


class Decision(Strict):
    asset: str
    event: str
    scene: str
    reason: str
    quality: list[Literal["blur", "exposure", "composition", "expression", "occlusion", "framing"]]
    pick: bool
    evidence: list[str]
    startMs: int
    endMs: int
    highlight: Highlight | None


class Request(Strict):
    asset: str
    kind: Literal["detail", "clip", "audio"]
    timesMs: list[int]
    startMs: int
    endMs: int
    crop: list[float] | None


class Answer(Strict):
    decisions: list[Decision]
    requests: list[Request]


def schema(assets, evidence):
    result = Answer.model_json_schema()
    definitions = result["$defs"]
    for name in ("Decision", "Request"):
        definitions[name]["properties"]["asset"]["enum"] = [a["id"] for a in assets]
    definitions["Decision"]["properties"]["evidence"]["items"]["enum"] = [
        item["id"] for item in evidence
    ]
    if not any(a["audioEnabled"] and a["durationMs"] for a in assets):
        definitions["Request"]["properties"]["kind"]["enum"].remove("audio")
    return result


def _explain(decision, asset, evidence):
    """Carry validated phases into the v1 reason without changing the wire format."""
    reason = decision.reason
    v1.text(reason, 500)
    highlight = decision.highlight
    if decision.startMs or decision.endMs:
        v1.require(asset["kind"] == "video" and decision.pick and highlight is not None)
        source = evidence[highlight.source]
        v1.require(source["kind"] in ("frames", "clip"))
        times = highlight.timesMs
        v1.require(len(times) == 3 and times == sorted(set(times)))
        v1.require(all(t in source["timesMs"] and decision.startMs <= t < decision.endMs
                       for t in times))
        if source["kind"] == "clip":
            v1.require(source["startMs"] <= decision.startMs and decision.endMs <= source["endMs"])
        v1.require(len(highlight.phases) == len(set(highlight.phases)) == 3)
        for phase in highlight.phases:
            v1.text(phase, 80)
        story = " → ".join(f"{t} ms {phase}" for t, phase in zip(times, highlight.phases))
        reason += f" ({highlight.kind} · {story})"
    else:
        v1.require(highlight is None)
    if asset["kind"] != "photo":
        kinds = {e["kind"] for e in evidence.values()}
        # Even when level measurements were authorized, no audio was played
        # to this model. Reject common listening claims in the model text.
        if "audio" in kinds:
            v1.require(not re.search(
                r"\b(heard|hear|audible|voice[sd]?|speech|says?|spoken|speaking|dialogue|"
                r"transcript|music|singing|laughter|cheers?|whispers?|silent|silence)\b|"
                r"听到|听见|聽到|语音|語音|说话|說話|歌声|笑声|音乐|音樂|对话|對話",
                " ".join((decision.event, decision.scene, reason)), re.I))
        visual = "Still and sampled frames" if asset["kind"] == "live" else "Sampled frames"
        audio = "sound levels only, no listening" if "audio" in kinds else "visual only"
        reason += f" [{visual}, {audio}]"
    return reason


def validate(raw, assets, evidence, remaining, usage):
    answer = Answer.model_validate(v1.decode_body(raw.encode("utf-8")))
    requests = [r.model_dump(exclude_none=True) for r in answer.requests]
    decisions = []
    if answer.decisions:
        v1.require([d.asset for d in answer.decisions] == [a["id"] for a in assets])
        for decision, asset in zip(answer.decisions, assets):
            refs = {e["id"]: e for e in evidence if e["asset"] == decision.asset}
            result = decision.model_dump(exclude={"highlight"})
            result.update(locked=False, reason=_explain(decision, asset, refs))
            decisions.append(result)
    result = dict(decisions=decisions, requests=requests, usage=usage)
    v1.check_usage(result)
    v1.check_review(result, assets, evidence, remaining)
    return result
