"""Advisory pc-work-v1. Accept only exclusive, attributed streams."""
import json
from collections import Counter

VERSION = 'pc-work-v1'
FIELDS = ('input_tokens', 'cached_input_tokens', 'output_tokens')


def size(value):
    return len(json.dumps(value, ensure_ascii=False, sort_keys=True,
                          separators=(',', ':')).encode())


def valid(counters):
    return (isinstance(counters, (tuple, list)) and len(counters) == 3
            and all(type(v) is int and v >= 0 for v in counters)
            and counters[1] <= counters[0])


def score(counters, scope):
    if not valid(counters):
        counters = None
    i, c, o = counters if counters is not None else (None, None, None)
    n = scope['eligible']
    unit, factor = 'total', 1
    if scope['seconds'] and not scope['mixed']:
        unit, factor = 'per minute', 60 / scope['seconds']
    elif n and not scope['mixed']:
        unit, factor = 'per 100', 100 / n
    weighted = ((i - c) * 20 + c + 100 * o) / 20 if counters is not None else None
    return dict(I=i, C=c, O=o, raw=i + o if counters is not None else None,
                weighted=weighted, unit=unit,
                value=round(weighted * factor, 4) if weighted is not None else None)


class Meter:
    def __init__(self, case):
        self.case = case
        self.counts = Counter(dict(calls=0, retries=0, rejected=0, repeats=0,
                                   payload_bytes=0, response_bytes=0, image_bytes=0,
                                   sheets=0, frames=0, cues=0, batches=0,
                                   duplicate_events=0, photo_decisions=0))
        self.events = {}
        self.modes = {}
        self.gap = None
        self.failure = None

    def observe(self, stream, turn, usage, *, cumulative=False):
        """Turn IDs are stable, ordered within a thread. Never add overlapping totals."""
        key = stream, turn
        values = tuple(usage.get(k) for k in FIELDS) if isinstance(usage, dict) else ()
        if not valid(values):
            self.gap = 'missing or invalid counters'
            return
        if self.modes.setdefault(stream, cumulative) != cumulative:
            self.gap = 'overlapping telemetry modes'
        if key in self.events:
            self.counts['duplicate_events'] += 1
            if self.events[key] != values:
                self.gap = 'conflicting duplicate'
        self.events[key] = values

    def totals(self):
        total = [0, 0, 0]
        for stream, cumulative in self.modes.items():
            prior = (0, 0, 0)
            for (owner, turn), values in sorted(self.events.items()):
                if owner != stream:
                    continue
                if values[1] - prior[1] > values[0] - prior[0]:
                    self.gap = 'invalid cached increment'
                for index, value in enumerate(values):
                    delta = value - prior[index]
                    if delta < 0:
                        self.gap = 'counter reset'
                    total[index] += delta
                if cumulative:
                    prior = values
        if self.counts['calls'] > len(self.events):
            self.gap = self.gap or 'missing telemetry'
        return None if self.gap else tuple(total)

    def request(self, payload_bytes, response_bytes, images, frames=0, cues=0):
        images = list(images)
        image_bytes = sum(path.stat().st_size for path in images)
        self.counts.update(calls=1, payload_bytes=payload_bytes, response_bytes=response_bytes,
                           image_bytes=image_bytes, sheets=len(images), frames=frames, cues=cues)
        return image_bytes

    def mock(self, prompt, result, images=(), frames=0, cues=0):
        """Fixed synthetic mapping from actual packets. No tokenizer or model."""
        sent, received = size(prompt), size(result)
        byte_count = self.request(sent, received, images, frames, cues)
        i = (sent + 3) // 4 + (byte_count + 255) // 256
        c = i // 2 if self.case == 'warm' else 0
        event = dict(zip(FIELDS, (i, c, (received + 3) // 4)))
        n = self.counts['calls']
        self.observe('mock', n, None if self.case == 'missing' and n == 1 else event)
        if self.case == 'repeated':
            self.observe('mock', n, event)
