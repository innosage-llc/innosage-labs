"""Check every presented frame of the six tab returns in testRecordTabCameraEntries.

Usage: python check-camera-tab-frames.py capture.mov settled.png xctest.log
Requires opencv-python-headless (local QA only). Capture the portrait Simulator
with simctl io recordVideo during the test; export the "Settled Record tab"
XCTest attachment. No personal media or hard-coded button colors are required.
"""
import re
import sys

import cv2


def main(movie, reference, log):
    with open(log) as f:
        line = next(line for line in f if "CAMERA_TAB_RECTS screen=" in line)
    coords = [float(n) for n in re.findall(r"-?\d+(?:\.\d+)?", line.split("screen=", 1)[1])]
    screen, shutter, camera = (coords[start:start+4] for start in (0, 4, 8))
    size = tuple(round(n) for n in screen[2:4])
    still = cv2.imread(reference, cv2.IMREAD_GRAYSCALE)
    assert still is not None, "Missing settled screenshot"
    still = cv2.resize(still, size, interpolation=cv2.INTER_AREA)

    def patch(rect):
        x, y, w, h = (round(n) for n in rect)
        # Keep the distinctive ink as well as part of the button surface.
        x, y = x + w // 8, y + h // 8
        return x, y, still[y:y+3*h//4, x:x+3*w//4]

    def locate(frame, template):
        x, y, roi = template
        top = max(0, y - 80)
        search = frame[top:min(size[1], y + roi.shape[0] + 80), :]
        _, confidence, _, pos = cv2.minMaxLoc(cv2.matchTemplate(search, roi, cv2.TM_CCOEFF_NORMED))
        return confidence, (pos[0] - x, pos[1] + top - y)

    anchor, pill = patch(shutter), patch(camera)
    capture = cv2.VideoCapture(movie)
    assert capture.isOpened(), "Unreadable simulator capture"
    entries, current = [], []
    while True:
        ok, image = capture.read()
        if not ok:
            break
        frame = cv2.resize(cv2.cvtColor(image, cv2.COLOR_BGR2GRAY), size, interpolation=cv2.INTER_AREA)
        if locate(frame, anchor)[0] < 0.90:
            if current:
                entries.append(current)
                current = []
            continue
        score, offset = locate(frame, pill)
        current.append(offset if score >= 0.85 else None)
    if current:
        entries.append(current)
    # A cold launch may also show Record. We only exercise the six warm tab entries.
    assert len(entries) in (6, 7), f"Expected six tab returns and optionally a cold launch, found {len(entries)}"
    entries = entries[-6:]
    bad = []
    for i, offsets in enumerate(entries, start=1):
        assert len(offsets) >= 2, f"Entry {i} lacks consecutive frames"
        drift = max((max(map(abs, xy)) for xy in offsets if xy is not None), default=None)
        print(f"Entry {i}: {len(offsets)} presented frames, first offset {offsets[0]} pt, max drift {drift} pt")
        if None in offsets or drift is None or drift > 1:
            bad.append(i)
    assert not bad, f"Add camera absent or moved more than 1 pt on tab returns {bad}"


if __name__ == "__main__":
    main(*sys.argv[1:])
