"""Strict v1 boundaries for the phone, untrusted media, and reviewer output."""

import base64
import binascii
import io
import json
import math
import re
import uuid

from PIL import Image

MAX_BODY = 5 * 1024 * 1024
MAX_IMAGE = 512 * 1024
# In a full eight-item batch, reserve space for every possible clip, detail
# and sound request before accepting even the first upload (see test_recovery).
MAX_SAMPLE = 192 * 1024
QUALITY = {"blur", "exposure", "composition", "expression", "occlusion", "framing"}
SENSITIVE = re.compile(
    r"\b(?:https?|file|ftp)://|\b(?:authorization\s*:|bearer\s+\S+|sk-[A-Za-z0-9_-]{12,})"
    r"|(?:^|\s)(?:/|~/|[A-Za-z]:[\\/])\S+",
    re.I,
)
USAGE = {"input": 0, "output": 0, "usd": 0, "elapsedMs": 0}
ACTIONS = {
    "cancel": (), "finish": ("revision",), "resume": (), "retry": ("revision",),
    "lock": ("asset",), "unlock": ("asset",),
    "keep": ("asset", "revision"), "exclude": ("asset", "revision"),
    "replace": ("asset", "other"), "available": ("asset",), "audio": ("enabled",),
    "reassess": ("instruction",),
    "compare": ("assets", "instruction", "revision"),
}


class Error(Exception):
    """Never include input, file paths, or provider diagnostics in a wire error."""

    def __init__(self, code=400):
        self.code = code
        self.label = {
            400: "invalid_request", 401: "unpaired", 403: "consent_required",
            404: "not_found", 409: "stale",
            410: "expired", 413: "too_large", 422: "invalid_media", 429: "limit",
            503: "unavailable",
        }[code]
        super().__init__(self.label)


def require(condition, code=400):
    if not condition:
        raise Error(code)


def fields(value, *keys):
    require(type(value) is dict and value.keys() == set(keys))


def integer(value, low=0, high=2**31 - 1):
    require(type(value) is int and low <= value <= high)


def text(value, limit):
    require(type(value) is str and 0 < len(value) <= limit and value.strip())
    require(all(c.isprintable() or c in "\n\t" for c in value))


def decode_body(data):
    def unique(pairs):
        obj = dict(pairs)
        require(len(obj) == len(pairs))
        return obj

    def invalid(_):
        raise Error()

    try:
        obj = json.loads(data.decode("utf-8"), object_pairs_hook=unique, parse_constant=invalid)
        require(type(obj) is dict)
        return obj
    except (ValueError, RecursionError, OverflowError):
        raise Error() from None


def alias(value):
    require(isinstance(value, str) and re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", value))


def validate_create(body):
    fields(body, "id", "audio", "assets")
    require(type(body["audio"]) is bool)
    require(isinstance(body["id"], str) and len(body["id"]) == 36)
    try:
        require(str(uuid.UUID(body["id"])) == body["id"].lower())
    except ValueError:
        raise Error() from None
    require(type(body["assets"]) is list and 1 <= len(body["assets"]) <= 128)
    seen = set()
    previous_day = 0
    for a in body["assets"]:
        fields(a, "id", "kind", "durationMs", "day", "minute", "available")
        alias(a["id"])
        require(a["id"] not in seen)
        seen.add(a["id"])
        require(type(a["available"]) is bool and a["kind"] in ("photo", "live", "video"))
        integer(a["durationMs"])
        if a["kind"] == "photo":
            require(a["durationMs"] == 0)
        elif a["available"]:
            require(a["durationMs"] > 0)
        integer(a["day"], 0, 30)
        integer(a["minute"], 0, 1439)
        # The phone supplied creation order. Local minutes repeat when clocks fall back.
        require(previous_day <= a["day"])
        previous_day = a["day"]


def validate_action(body):
    name = body.get("action")
    require(type(name) is str and name in ACTIONS)
    if name == "available" and "durationMs" in body:
        fields(body, "action", "asset", "durationMs")
        integer(body["durationMs"], 1)
    else:
        fields(body, "action", *ACTIONS[name])
    for key in ("asset", "other"):
        if key in body:
            alias(body[key])
    if name == "audio":
        require(type(body["enabled"]) is bool)
    if name in ("retry", "finish", "compare", "keep", "exclude"):
        integer(body["revision"])
    if name in ("reassess", "compare"):
        text(body["instruction"], 500)
    if name == "compare":
        assets = body["assets"]
        require(type(assets) is list and 2 <= len(assets) <= 8)
        for asset in assets:
            alias(asset)
        require(len(assets) == len(set(assets)))
    return name


def _jpeg(data, side):
    # Only conventional JPEG coding segments and a minimal JFIF header.
    # Inspect every segment (including between scans) before the decoder.
    require(data.startswith(b"\xff\xd8"), 422)
    pos = 2
    scans = 0
    frame = False
    while pos < len(data):
        require(data[pos] == 255, 422)
        while pos < len(data) and data[pos] == 255:
            pos += 1
        require(pos < len(data), 422)
        marker = data[pos]
        pos += 1
        if marker == 0xD9:
            require(scans and pos == len(data), 422)
            break
        if scans and (marker == 0 or 0xD0 <= marker <= 0xD7):
            pos = data.find(b"\xff", pos)
            require(pos >= 0, 422)
            continue
        require(marker in (0xC0, 0xC1, 0xC2, 0xC4, 0xDA, 0xDB, 0xDD, 0xE0), 422)
        size = int.from_bytes(data[pos:pos + 2], "big")
        require(2 <= size <= len(data) - pos, 422)
        if marker in (0xC0, 0xC1, 0xC2):
            require(not frame and size >= 11, 422)
            for offset in (3, 5):
                pixels = int.from_bytes(data[pos + offset:pos + offset + 2], "big")
                require(0 < pixels <= side, 422)
            frame = True
        if marker == 0xE0:
            require(size == 16 and data[pos + 2:pos + 7] == b"JFIF\x00"
                    and data[pos + 14:pos + 16] == b"\0\0", 422)
        pos += size
        if marker == 0xDA:
            require(frame, 422)
            scans += 1
            require(scans <= 20, 422)
            pos = data.find(b"\xff", pos)
            require(pos >= 0, 422)
    else:
        raise Error(422)
    try:
        with Image.open(io.BytesIO(data), formats=["JPEG"]) as im:
            require(max(im.size) <= side and im.mode in ("RGB", "L"), 422)
            im.load()
    except (OSError, SyntaxError, ValueError, Image.DecompressionBombError):
        raise Error(422) from None


def decode_upload(request, values):
    require(type(values) is list and len(values) == (len(request["timesMs"]) or 1), 422)
    parts = []
    for value in values:
        require(type(value) is str and len(value) <= 4 * ((MAX_IMAGE + 2) // 3), 422)
        try:
            data = base64.b64decode(value, validate=True)
        except (ValueError, binascii.Error):
            raise Error(422) from None
        require(0 < len(data) <= MAX_IMAGE, 422)
        if request["kind"] == "audio":
            require(len(data) == 32 * (request["endMs"] - request["startMs"]), 422)
        else:
            if request["kind"] != "detail":
                require(len(data) <= MAX_SAMPLE, 413)
            _jpeg(data, 1280 if request["kind"] == "detail" else 512)
        parts.append(data)
    return parts


def check_request(req, asset):
    keys = ["asset", "kind", "timesMs", "startMs", "endMs"]
    if "crop" in req:
        keys.append("crop")
        require(req["kind"] == "detail")
        crop = req["crop"]
        require(type(crop) is list and len(crop) == 4)
        require(all(type(n) in (int, float) and 0 <= n <= 1 for n in crop))
        x, y, w, h = crop
        require(w > 0 and h > 0 and x + w <= 1 and y + h <= 1)
    fields(req, *keys)
    kind, times = req["kind"], req["timesMs"]
    start, end = req["startMs"], req["endMs"]
    duration = asset["durationMs"]
    integer(start, 0, duration)
    integer(end, 0, duration)
    require(type(times) is list and len(times) <= 9)
    for at in times:
        integer(at, 0, duration - 1)
    require(times == sorted(set(times)))
    if kind == "detail":
        require(start == end == 0 and len(times) <= int(duration > 0))
        require(asset["kind"] != "video" or len(times) == 1)
    else:
        require(kind in ("clip", "audio") and 0 < end - start <= 6000)
        if kind == "audio":
            require(asset["audioEnabled"] and not times)
        else:
            require(3 <= len(times) and start <= times[0] and times[-1] < end)


def check_usage(result):
    extra = ["comparison"] if "comparison" in result else []
    fields(result, "usage", "decisions", "requests", *extra)
    usage = result["usage"]
    fields(usage, *USAGE)
    for key in ("input", "output", "elapsedMs"):
        integer(usage[key])
    usd = usage["usd"]
    require(type(usd) in (int, float) and 0 <= usd <= 1_000_000 and math.isfinite(usd))
    return usage


# Neither review mode plays recordings to the model. The only service-generated
# sound annotation describes the numeric envelope. This text check is additional
# defense, independent of consent, evidence scope and transport validation.
LEVELS = "sound levels only, no listening"
_DISCLOSURE = re.compile(
    r"\b(?:no (?:sound|audio) (?:was |is )?(?:provided|supplied|available)|"
    r"listen to (?:the )?(?:sound|audio) locally)\b", re.I)
_UNSUPPORTED_SOUND = re.compile(
    r"\b(?:audio|sounds?|speech|hear(?:d|ing)?|listens?|listening|audible|voice[sd]?|"
    r"say(?:s|ing)?|said|speak(?:s|ing)?|spoken?|talk(?:s|ed|ing)?|dialogue|transcript|silent|silence|"
    r"(?:whisper|murmur|yell|call|shout|scream|chant|mutter|cheer|exclaim|chatter)(?:s|ed|ing)?|"
    r"repl(?:y|ies|ied|ying)|told|sings?|singing|sang|sung|songs?|music|soundtrack|laughter|"
    r"applause|noises?|loud(?:ly|ness)?)\b|"
    r"[\"“”«»「」『』]|(?<!\w)[‘']\S.*?[’'](?!\w)|"
    r"听到|听见|聽到|声音|聲音|語音|语音|音频|音樂|音乐|说话|說話|歌声|歌聲|笑声|笑聲|"
    r"无声|無聲|静音|对话|對話|掌声|掌聲|唱歌|低语|低語|喊道|叫喊|说道|說道", re.I)


def visual_text(value):
    require(not _UNSUPPORTED_SOUND.search(_DISCLOSURE.sub("", value)))


def check_review(result, assets, evidence, remaining):
    """Check coverage again at the persistence boundary, even with an injected reviewer."""
    decisions, requests = result["decisions"], result["requests"]
    require(type(decisions) is list and type(requests) is list)
    if result.get("comparison") == {"basis": "insufficient", "targets": []}:
        require(not decisions and not requests)
        return
    require(bool(decisions) != bool(requests))
    batch = {a["id"]: a for a in assets}
    if requests:
        require(len(requests) <= 8)
        seen = {(r["asset"], r["kind"]) for r in evidence}
        for req in requests:
            require(type(req) is dict)
            alias(req.get("asset"))
            require(req["asset"] in batch)
            check_request(req, batch[req["asset"]])
            key = req["asset"], req["kind"]
            require(key not in seen)
            seen.add(key)
        return
    require(len(decisions) == len(batch))
    for d in decisions:
        fields(d, "asset", "event", "scene", "reason", "quality", "evidence", "startMs",
               "endMs", "locked", "pick")
        alias(d["asset"])
        require(d["asset"] in batch)
        a = batch.pop(d["asset"])
        for key in ("event", "scene", "reason"):
            text(d[key], 1000 if key == "reason" else 150)
            require(not SENSITIVE.search(d[key]))
        require(type(d["pick"]) is bool and d["locked"] is False)
        tags = d["quality"]
        require(type(tags) is list and all(type(t) is str and t in QUALITY for t in tags))
        require(len(set(tags)) == len(tags))
        expected = {r["id"] for r in evidence if r["asset"] == a["id"]}
        refs = d["evidence"]
        require(type(refs) is list and refs and all(type(r) is str for r in refs))
        require(len(refs) == len(expected) and set(refs) == expected)
        start, end = d["startMs"], d["endMs"]
        integer(start, 0, a["durationMs"])
        integer(end, 0, a["durationMs"])
        local = [r for r in evidence if r["asset"] == a["id"]]
        visual_text(d["event"])
        visual_text(d["scene"])
        reason = d["reason"]
        if any(r["kind"] == "audio" for r in local):
            reason = reason.removesuffix(f", {LEVELS}]")
        visual_text(reason)
        if start or end:
            require(a["kind"] == "video" and d["pick"] and start < end)
            require(any(len({t for t in r["timesMs"] if start <= t < end}) >= 3
                        for r in local if r["kind"] == "frames" or (r["kind"] == "clip"
                        and r["startMs"] <= start and end <= r["endMs"])))
        if d["pick"] and a["kind"] != "video":
            remaining -= 1
            require(remaining >= 0)
