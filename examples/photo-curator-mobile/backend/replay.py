"""Scripted Sunny Park decisions by manifest position. This does no image or sound inference."""

from .protocol import USAGE

# Position in fixtures/weekend.py. Repeat rows in the scale case follow the same sequence.
HERO = {
    1: ("Portraits", "Sharp, open eyes and a clear smile win over the next two takes."),
    2: ("Portraits", "Motion blur softens the smile. The first portrait is sharper."),
    3: ("Portraits", "Closed eyes lose the connection in the first portrait."),
    4: ("Together", "The second face and raised hand add a wave absent from the solo shots."),
    5: ("Together", "Timed frames preserve the smile that the Live Photo cover misses."),
    6: ("Together", "Keep the brief wave from the hand rising through the return."),
    7: ("At the desk", "The notebook and cup leave a quiet pause between gatherings."),
    8: ("Cake", "Three lit candles set up the later change in the birthday clip."),
    9: ("Cake", "Two expressions and the balloons put the cake in context."),
    10: ("Cake", "The timed frames bracket the change in candlelight."),
    11: ("Sunset", "The quiet sunset needs the whole take for the slow change in light."),
}


def role(index):
    if 12 <= index <= 103:
        return (1, 2, 3, 4, 7, 8, 9)[(index - 12) % 7]
    if 104 <= index <= 110:
        return (6, 10, 11)[(index - 104) % 3]
    return index


def sample_order(manifest):
    """Only replay named scenes for the agreed Sunny Park manifest."""
    minutes = (560, 560, 560, 561, 564, 566, 675, 900, 901, 903, 905)
    if len(manifest) not in (11, 12, 110):
        return {}
    for i, a in enumerate(manifest, 1):
        part = role(i)
        minute = minutes[i - 1] if i <= 11 else (915 if len(manifest) == 12 else 898 + i)
        duration = {5: 2000, 6: 2200, 10: 10000, 11: 4000}.get(part, 0)
        kind = "live" if part == 5 else "video" if duration else "photo"
        if (a["day"], a["minute"], a["kind"], a["durationMs"]) != (0, minute, kind, duration):
            return {}
    return {a["id"]: i for i, a in enumerate(manifest, 1)}


def replay(*, order, assets, evidence, instruction, remaining, **_):
    decisions, requests = [], []
    for a in assets:
        asset = a["id"]
        index = order.get(asset, 0)
        part = role(index) if len(order) != 12 or index != 12 else 12
        accepted = {r["kind"]: r["id"] for r in evidence if r["asset"] == asset}

        def request(kind, start=0, end=0, times=()):
            if kind not in accepted:
                requests.append(dict(asset=asset, kind=kind, timesMs=list(times),
                                     startMs=start, endMs=end))

        start = end = 0
        kind, duration = a["kind"], a["durationMs"]
        if index == 1 and kind == "photo":
            request("detail")
        if kind == "video":
            if part == 6:
                start, end = 0, min(duration, 2200)
            elif part == 10 and duration >= 6600:
                start, end = 2400, 6600
                if a["audioEnabled"] and index == 10:
                    request("audio", 4200, 6200)
            if end and (index <= 11 or part == 10):
                times = ([2800, 3500, 4000, 4400, 5000, 6000, 6450] if part == 10 else
                         sorted({start + i * (end - start - 1) // 6 for i in range(7)}))
                request("clip", start, end, times=times)
        event = "Sunny Park" if part <= 6 else "Quiet break" if part == 7 else "Birthday"
        scene, reason = HERO.get(part, ("Weekend", "Additional view in this replay."))
        expected = "video" if part in (6, 10, 11) else "live" if part == 5 else "photo"
        if expected != kind or not index:
            event = scene = "Weekend"
            reason = "Sample choice by capture order. Use live mode for visual review."
        if "audio" in accepted:
            reason += " The fixture includes the greeting from 4.2 to 6.2 seconds."
        quality = ["blur"] if part == 2 else ["expression"] if part == 3 else []
        pick = kind == "video" or (remaining > 0 and not quality)
        if instruction and kind == "photo" and part in (4, 8):
            if "motion" in instruction.casefold():
                pick = False
                reason = "The replay favors the moving version after the motion request."
            elif "quiet" in instruction.casefold():
                pick = False
                reason = "The replay leaves more space for the quiet interlude."
        if kind != "video":
            remaining -= int(pick)
        if index > 11 and not pick and not quality:
            reason = "An earlier view already covers this scene in the nine-photo selection."
        if index:
            reason = "Fixture · " + reason
        decisions.append(dict(asset=asset, event=event, scene=scene, reason=reason,
                              startMs=start, endMs=end, pick=pick, locked=False,
                              evidence=list(accepted.values()), quality=quality))
    return dict(usage=USAGE.copy(), decisions=[] if requests else decisions, requests=requests)
