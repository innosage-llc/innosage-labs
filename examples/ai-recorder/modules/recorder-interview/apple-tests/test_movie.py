"""Exercise the iOS writer on macOS with entirely synthetic media.

From the Recorder root, run python3 modules/recorder-interview/apple-tests/test_movie.py.
Requires Xcode, ffmpeg and ffprobe.
"""
from array import array
import json
from pathlib import Path
from subprocess import check_call, check_output
from tempfile import TemporaryDirectory
import unittest

ROOT = Path(__file__).resolve().parents[1]


def probe(path):
    return json.loads(check_output([
        "ffprobe", "-v", "error", "-show_streams", "-of", "json", path
    ]))["streams"]


def decode(path, start, *options):
    return check_output(["ffmpeg", "-v", "error", "-ss", str(start), "-i", path, *options, "-"])


class MovieTest(unittest.TestCase):
    def test_privacy_intervals_and_recovery(self):
        with TemporaryDirectory() as temp:
            executable = Path(temp) / "MovieTest"
            check_call(["xcrun", "swiftc", "-O", "apple/InterviewMovie.swift", "apple/InterviewStorage.swift",
                        "apple-tests/MovieTest.swift", "-o", executable], cwd=ROOT)
            sound, silent = check_output([executable, temp], text=True, timeout=45).splitlines()
            self.assertEqual(set((Path(temp) / "Saved").glob("*.mp4")), {Path(sound), Path(silent)})
            self.assertFalse(list((Path(temp) / "Pending").iterdir()))
            video, audio = probe(sound)
            self.assertEqual((video["codec_name"], video["width"], video["height"]), ("h264", 1280, 720))
            self.assertEqual(audio["codec_name"], "aac")
            for track in video, audio:
                self.assertAlmostEqual(float(track["duration"]), 3.0, delta=0.05)
            portrait, = probe(silent)
            self.assertEqual(portrait["codec_name"], "h264")
            self.assertIn(90, [abs(item.get("rotation", 0)) for item in portrait["side_data_list"]])
            for path in (sound, silent):
                for time, black in [(0.94, False), (1.0, True), (1.5, True), (1.93, True), (2.0, False)]:
                    frame = decode(path, time, "-frames:v", "1", "-an", "-pix_fmt", "gray", "-f", "rawvideo")
                    self.assertEqual(len(frame), 1280 * 720)
                    self.assertLessEqual(max(frame) if black else 255 - min(frame), 2)
            for time, muted in [(0.25, False), (1.14, False), (1.77, True), (2.22, True), (2.60, False)]:
                data = decode(sound, time, "-vn", "-t", "0.1", "-f", "s16le")
                pcm = array("h", data)
                self.assertGreater(len(pcm), 4000)
                rms = (sum(x * x for x in pcm) / len(pcm)) ** 0.5
                if muted:
                    self.assertLess(rms, 3)
                else:
                    self.assertGreater(rms, 5000)


if __name__ == "__main__":
    unittest.main()
