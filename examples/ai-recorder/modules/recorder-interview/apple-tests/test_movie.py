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
from uuid import uuid4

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
            check_call(["xcrun", "swiftc", "-O", "apple/InterviewMovie.swift", "apple/InterviewCapturePolicy.swift", "apple/InterviewStorage.swift", "apple/SmallerVideo.swift",
                        "apple-tests/MovieTest.swift", "-o", executable], cwd=ROOT)
            with TemporaryDirectory() as cache:
                black, mixed = check_output([executable, cache, "black"], text=True, timeout=45).splitlines()
                for path in [black, mixed]:
                    video, audio = probe(path)
                    self.assertEqual((video["codec_name"], audio["codec_name"]), ("h264", "aac"))
                    for track in [video, audio]:
                        self.assertAlmostEqual(float(track["duration"]), 3, delta=0.06)
                    for t in [0, 0.5, 1.5, 2.5]:
                        frame = decode(path, t, "-frames:v", "1", "-pix_fmt", "gray", "-f", "rawvideo")
                        self.assertEqual(len(frame), 1280 * 720)
                        black_frame = path == black or t != 1.5
                        self.assertLessEqual(max(frame) if black_frame else 255 - min(frame), 2)
                        tone = array("h", decode(path, t, "-vn", "-t", "0.2", "-f", "s16le"))
                        self.assertGreater(max(map(abs, tone)), 5000)
            self.check_smaller_copy(executable)
            with TemporaryDirectory() as cache:
                picker = Path(cache) / "DocumentPicker"
                picker.mkdir()
                name = str(uuid4()) + ".MOV"
                original = (Path(__file__).resolve().parents[3] / "test-fixtures/subtitles/three-tones.mov").read_bytes()
                (picker / name).write_bytes(original)
                saved = Path(check_output([executable, cache, name, "import"], text=True).strip())
                self.assertEqual(saved.suffix, ".mov")
                self.assertEqual(saved.read_bytes(), original)
                self.assertFalse((picker / name).exists())
            self.check_audio_tail(executable)
            sound, silent, muted = check_output([executable, temp], text=True, timeout=45).splitlines()
            self.assertEqual(set((Path(temp) / "Saved").glob("*.mp4")), {Path(sound), Path(silent), Path(muted)})
            self.assertGreater(Path(sound).stat().st_size, 256 * 1024 ** 2)
            self.assertEqual(probe(muted)[1]["codec_name"], "aac")
            silent_pcm = array("h", decode(muted, 0.1, "-vn", "-t", "2.5", "-f", "s16le"))
            self.assertLess(max(map(abs, silent_pcm)), 3)
            directory = Path(temp) / "Extraction" / "recorder-interview-audio"
            derived, = directory.glob("*.m4a")
            stream, = probe(derived)
            self.assertEqual(stream["codec_name"], "aac")
            # Apple's gapless M4A can count encoder priming in its container duration.
            # Verify the actual decoded samples, including the first and last frame.
            def pcm_from_start(path):
                return check_output(["ffmpeg", "-v", "error", "-i", path, "-vn", "-f", "s16le", "-"])
            self.assertEqual(pcm_from_start(derived), pcm_from_start(sound))
            # Simulate a saved pre-marker movie with a leading empty edit.
            legacy = Path(temp) / "Saved" / (str(uuid4()).upper() + ".mp4")
            check_call(["ffmpeg", "-v", "error", "-i", sound, "-itsoffset", "0.120", "-i", sound,
                        "-map", "0:v:0", "-map", "1:a:0", "-c", "copy", "-use_editlist", "1", legacy])
            original = legacy.read_bytes()
            check_call([executable, temp, legacy.name, "delayed"], timeout=30)
            self.assertEqual(legacy.read_bytes(), original)
            prepared = directory / legacy.with_suffix(".m4a").name
            self.assertEqual([s["codec_name"] for s in probe(prepared)], ["aac"])
            self.assertTrue(any(pcm_from_start(prepared)))
            self.check_long_camera_audio(executable, Path(temp), directory)
            self.assertEqual(derived.with_suffix(".m4a.name").read_text(), Path(sound).name)
            timing = json.loads(derived.with_suffix(".m4a.subtitle-offset-ms").read_text())
            self.assertEqual(timing["offsetMs"], 0)
            self.assertAlmostEqual(timing["durationMs"], 3000, delta=50)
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


    def check_smaller_copy(self, executable):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "Saved").mkdir()
            movie = root / "Saved" / (str(uuid4()).upper() + ".mp4")
            check_call(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=640x360:r=30:d=5",
                        "-f", "lavfi", "-i", "sine=frequency=550:sample_rate=48000:duration=5",
                        "-vf", "drawbox=c=black:t=fill:enable='between(t,1,4)'", "-c:v", "libx264",
                        "-crf", "12", "-g", "30", "-bf", "0", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", movie])
            size = movie.stat().st_size
            def pcm(path):
                return check_output(["ffmpeg", "-v", "error", "-i", path, "-vn", "-f", "s16le", "-"])

            audio = pcm(movie)
            copy = Path(check_output([executable, root, movie.name, "smaller"], text=True, timeout=60).strip())
            self.assertFalse(movie.exists())
            self.assertLess(copy.stat().st_size, size)
            self.assertEqual(pcm(copy), audio)
            self.assertEqual(list((root / "Pending").iterdir()), [])
            tracks = probe(copy)
            video, = (t for t in tracks if t["codec_type"] == "video")
            self.assertEqual((video["width"], video["height"]), (640, 360))
            self.assertLess(int(video["nb_frames"]), 75)
            self.assertAlmostEqual(float(video["duration"]), 5, delta=0.05)

    def check_audio_tail(self, executable):
        # The last black picture ends before the last AAC packet. AVFoundation
        # can report a movie duration shorter than the audio track in this case.
        with TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "Saved").mkdir()
            movie = root / "Saved" / (str(uuid4()).upper() + ".mp4")
            check_call(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=640x360:r=30:d=10",
                        "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=10",
                        "-vf", "select='if(lt(t,2),1,not(mod(n,6)))',drawbox=enable='gte(t,2)':color=black:t=fill",
                        "-fps_mode", "vfr", "-c:v", "libx264", "-g", "30", "-preset", "ultrafast",
                        "-crf", "12", "-c:a", "aac", "-b:a", "96k", movie])
            video, audio = probe(movie)
            self.assertLess(float(video["duration"]), float(audio["duration"]) - 0.1)
            delayed = root / "delayed.mp4"
            check_call(["ffmpeg", "-v", "error", "-i", movie, "-itsoffset", "0.120", "-i", movie,
                        "-map", "0:v", "-map", "1:a", "-c", "copy", "-use_editlist", "1", delayed])

            def sound_hash(path, codec):
                return check_output(["ffmpeg", "-v", "error", "-i", path, "-map", "0:a:0",
                                     "-c:a", codec, "-f", "hash", "-hash", "sha256", "-"])

            source = [sound_hash(movie, codec) for codec in ("copy", "pcm_s16le")]
            copy = Path(check_output([executable, root, movie.name, "smaller"], text=True, timeout=60).strip())
            tracks = probe(copy)
            saved, = (t for t in tracks if t["codec_type"] == "audio")
            self.assertAlmostEqual(float(saved["duration"]), 10, delta=0.001)
            self.assertEqual(saved["nb_frames"], audio["nb_frames"])
            self.assertEqual([sound_hash(copy, codec) for codec in ("copy", "pcm_s16le")], source)

            # A delayed first sample needs a precise MP4 edit across the same sparse tail.
            with TemporaryDirectory() as second:
                folder = Path(second)
                (folder / "Saved").mkdir()
                shifted = delayed.rename(folder / "Saved" / movie.name)
                _, expected = probe(shifted)
                self.assertGreater(float(expected["start_time"]), 0.09)
                payload = sound_hash(shifted, "copy")
                result = Path(check_output([executable, folder, shifted.name, "smaller"],
                                           text=True, timeout=60).strip())
                actual, = (t for t in probe(result) if t["codec_type"] == "audio")
                for key in ("start_time", "duration"):
                    self.assertAlmostEqual(float(actual[key]), float(expected[key]), delta=0.001)
                self.assertEqual(sound_hash(result, "copy"), payload)

    def check_long_camera_audio(self, executable, root, directory):
        # Loop encoded packets at the camera's 96 kb/s to cross the old 48 MiB cap.
        sample = root / "sample.aac"
        check_call(["ffmpeg", "-v", "error", "-f", "lavfi", "-i",
                    "sine=frequency=550:sample_rate=48000:duration=10", "-c:a", "aac", "-b:a", "96k", sample])
        movie = root / "Saved" / (str(uuid4()).upper() + ".mp4")
        check_call(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=size=64x64:rate=1",
                    "-stream_loop", "-1", "-i", sample, "-t", "4500", "-c:v", "libx264",
                    "-preset", "ultrafast", "-c:a", "copy", "-bsf:a", "aac_adtstoasc", movie])
        check_call([executable, root, movie.name, "long"], timeout=90)
        audio = directory / movie.with_suffix(".m4a").name
        self.assertGreater(audio.stat().st_size, 48 * 1024 ** 2)
        self.assertEqual([s["codec_name"] for s in probe(audio)], ["aac"])

        def audio_hash(path):
            return check_output(["ffmpeg", "-v", "error", "-i", path, "-map", "0:a:0",
                                 "-c:a", "copy", "-f", "hash", "-hash", "sha256", "-"])

        self.assertEqual(audio_hash(movie), audio_hash(audio))
        over = root / "Saved" / (str(uuid4()).upper() + ".mp4")
        check_call(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=size=64x64:rate=1/60",
                    "-i", sample, "-t", "14460", "-c:v", "libx264", "-c:a", "copy", over])
        check_call([executable, root, over.name, "over-duration"], timeout=30)
        self.assertFalse(list(directory.glob(f"*{over.stem}*")))


if __name__ == "__main__":
    unittest.main()
