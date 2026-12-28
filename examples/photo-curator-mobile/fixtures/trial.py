"""Local-only integration exercise. This client has no user-supplied input or URL."""
import base64
from collections import Counter
from contextlib import contextmanager
import hashlib
import http.client
from io import BytesIO
import json
from pathlib import Path
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import uuid

from PIL import Image

from .reference import BASELINE, compare, require, validate_completion
from .weekend import generate


class OfflineOnly:
    """Deny non-loopback resolution, connections and datagrams in both Python peers."""
    def __init__(self):
        self.allowed = set()
        self.denied = 0

    def __call__(self, event, args):
        if event in ("socket.getaddrinfo", "socket.gethostbyname", "socket.gethostbyaddr"):
            host = args[0]
        elif event in ("socket.connect", "socket.sendto", "socket.sendmsg"):
            address = args[1]
            host = address[0] if isinstance(address, tuple) else None
        else:
            return
        if host != "127.0.0.1":
            self.denied += 1
            raise PermissionError("offline trial")
        self.allowed.add(host)


def transcode(source, *args):
    return subprocess.check_output([
        "ffmpeg", "-nostdin", "-v", "error", "-protocol_whitelist", "file,pipe",
        "-i", str(source), "-map_metadata", "-1", *args, "pipe:1",
    ], timeout=15)


class Evidence:
    def __init__(self, root, rows):
        self.root = root
        self.local = {r["id"]: r for r in rows}
        self.movies = {}

    def video_frame(self, path, ms):
        # Decode these short, constant-rate synthetic clips exactly once per unique take.
        key = hashlib.sha256(path.read_bytes()).digest()
        if key not in self.movies:
            info = json.loads(subprocess.check_output([
                "ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                "stream=width,height,r_frame_rate", "-of", "json", str(path),
            ], timeout=5))["streams"][0]
            width, height = info["width"], info["height"]
            num, den = map(int, info["r_frame_rate"].split("/"))
            raw = transcode(path, "-an", "-f", "rawvideo", "-pix_fmt", "rgb24")
            self.movies[key] = width, height, num, den, raw
        width, height, num, den, raw = self.movies[key]
        stride = width * height * 3
        frame = ms * num // (1000 * den)
        offset = frame * stride
        return Image.frombytes("RGB", (width, height), raw[offset:offset + stride]), frame * 1000 * den // num

    def render(self, request, audio):
        return self.sample(request, audio)[0]

    def sample(self, request, audio):
        row = self.local.get(request["asset"])
        require(row and row["available"], "asset out of scope")
        path = self.root / row["file"]
        movie = self.root / (row["motion"] or row["file"])
        kind, times = request["kind"], request["timesMs"]
        require(times == sorted(set(times)) and all(0 <= ms < row["durationMs"] for ms in times),
                "invalid times")
        if kind in ("clip", "audio"):
            start, end = request["startMs"], request["endMs"]
            require(0 <= start < end <= row["durationMs"] and end - start <= 6000, "bad range")
            if kind == "audio":
                require(audio and not times, "audio not authorized")
                chunk = transcode(movie, "-ss", str(start / 1000), "-t", str((end-start) / 1000),
                                  "-vn", "-ac", "1", "-ar", "16000", "-f", "s16le")
                require(len(chunk) == 32 * (end-start), "incomplete sound")
                return [chunk], []
            require(all(start <= ms < end for ms in times), "clip times outside segment")
        if kind in ("frames", "clip"):
            require(3 <= len(times) <= 9, "unbounded frames")
        else:
            require((kind == "preview" and not times) or (kind == "detail" and len(times) <= 1),
                    "invalid request")
        output, observed = [], []
        for ms in times or [None]:
            if ms is None:
                source = Image.open(path)
            else:
                source, at = self.video_frame(movie, ms)
                require(at >= max(ms - 250, request.get("startMs", 0)) and (not observed or at > observed[-1]),
                        "frame outside scope or repeated")
                observed.append(at)
            with source as image:
                clean = image.convert("RGB")
                # Conversion can carry JPEG COM and ICC metadata forward.
                clean.info.clear()
                if "crop" in request:
                    x, y, w, h = request["crop"]
                    require(kind == "detail" and 0 <= x < x+w <= 1 and 0 <= y < y+h <= 1, "crop")
                    clean = clean.crop((x*clean.width, y*clean.height, (x+w)*clean.width, (y+h)*clean.height))
                side = 1280 if kind == "detail" else 320
                clean.thumbnail((side, side))
                stream = BytesIO()
                clean.save(stream, format="JPEG", quality=86)
                data = stream.getvalue()
                require(data != path.read_bytes() and b"Exif" not in data, "metadata or original")
                output.append(data)
        return output, observed


@contextmanager
def serve(state, port=0, *, test_reviewer=None):
    from backend.server import Service
    mode = "fixture" if test_reviewer is None else "live"
    from backend.storage import Limits
    server = Service(state, "127.0.0.1", port, mode, reviewer=test_reviewer,
                     limits=Limits(1000, 5000) if mode == "live" else None)
    thread = threading.Thread(target=server.serve_forever, args=(0.05,))
    thread.start()
    try:
        yield server.pairing(), server.server_address[1]
    finally:
        server.shutdown()
        thread.join(timeout=5)
        server.server_close()
        require(not thread.is_alive(), "server did not exit")


class Client:
    def __init__(self, qr, port, *, stubbed_sdk=False):
        self.pin, self.port = qr["pin"], port
        self.token = None
        self.mode = "live" if stubbed_sdk else "fixture"
        require(qr["origin"] == f"https://127.0.0.1:{port}" and qr["mode"] == self.mode,
                "trial only permits synthetic loopback jobs")
        response = self.call("POST", "/v1/pair", {k: qr[k] for k in ("origin", "challenge")})
        require(response["mode"] == self.mode and response["provider"] == qr["provider"],
                "unexpected deployment")
        self.token = response["token"]

    def call(self, method, path, body=None, *, interrupt=False, status=200):
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        context.check_hostname = False
        context.verify_mode = ssl.CERT_NONE  # Check the exact trusted QR pin before sending anything.
        connection = http.client.HTTPSConnection("127.0.0.1", self.port, context=context, timeout=10)
        try:
            connection.connect()
            require(hashlib.sha256(connection.sock.getpeercert(True)).hexdigest() == self.pin,
                    "unexpected certificate")
            headers = {"Content-Type": "application/json"}
            if self.mode == "live" and method == "POST" and path.startswith("/v1/jobs"):
                path = path.replace("/v1/", "/v2/", 1)
                headers["X-Curator-Consent"] = "openai-luna-medium-1/1000/5000/54"
            if self.token:
                headers["Authorization"] = "Bearer " + self.token
            data = json.dumps(body).encode() if body is not None else None
            if interrupt:
                headers["Content-Length"] = str(len(data))
                connection.request(method, path, data[:len(data)//2], headers)
                return
            connection.request(method, path, data, headers)
            response = connection.getresponse()
            require(response.status == status, f"unexpected HTTP status {response.status}")
            return json.loads(response.read())
        finally:
            connection.close()


def collect(base, rows, client, *, audio, interrupt):
    started = time.monotonic()
    media = Evidence(base, rows)
    assets = [{k: r[k] for k in ("id", "kind", "durationMs", "day", "minute", "available")}
              for r in rows]
    body = dict(id=str(uuid.uuid4()), assets=assets, audio=audio)
    path = "/v1/jobs/" + body["id"]
    job = client.call("POST", "/v1/jobs", body)
    uploaded, totals = {}, Counter()
    while job["status"] in ("waiting", "reviewing"):
        require(time.monotonic() - started < 90 and len(uploaded) < 400, "stalled")
        if job["status"] == "reviewing":
            time.sleep(0.03)
            job = client.call("GET", path)
            continue
        request = job["requests"][0]
        key, kind = request["id"], request["kind"]
        require(key not in uploaded, "repeated accepted request")
        data, observed = media.sample(request, audio)
        payload = {"request": key, "data": [base64.b64encode(d).decode() for d in data]}
        if observed:
            payload["timesMs"] = observed
        if interrupt and not uploaded:
            client.call("POST", path + "/evidence", payload, interrupt=True)
            refreshed = client.call("GET", path)
            require(refreshed["bytes"] == 0 and refreshed["requests"][0] == request,
                    "partial upload counted as evidence")
        job = client.call("POST", path + "/evidence", payload)
        uploaded[key] = dict(request, timesMs=observed)
        totals[kind] += sum(map(len, data))
    return path, job, uploaded, totals


def run_case(base, rows, client, *, audio, interrupt):
    started = time.monotonic()
    path, job, uploaded, totals = collect(base, rows, client, audio=audio, interrupt=interrupt)
    validate_completion(job, uploaded)
    require(job["bytes"] == totals.total() and job["audioBytes"] == totals["audio"], "byte mismatch")
    require(job["mode"] == client.mode, "unexpected deployment")
    if client.mode == "fixture":
        require(job["usage"]["usd"] == 0, "unexpected billing")
    require(totals["detail"] and totals["clip"] and bool(totals["audio"]) == audio, "missing evidence")
    result = compare(job["decisions"])
    require(not result["differentPhotos"] and result["burstComparisons"] == 2, "burst mismatch")
    require(result["videoPicks"] == sorted(BASELINE["videos"]), "brief or quiet clip missing")
    require(result["eventMembers"] == BASELINE["events"], "event membership mismatch")
    start, end = result["timedPicks"]["a010"]
    require(start <= BASELINE["speechMs"][0] and end >= BASELINE["speechMs"][1], "cut off greeting")
    report = client.call("GET", path + "/export")
    serialized = json.dumps(report)
    require(all(s not in serialized for s in ("IMG_", "VID_", "Exif", "latitude", "longitude",
                                             client.token, "base64", "challenge", str(base))),
            "sensitive output")
    require(report["decisions"] == job["decisions"], "export drift")
    require(report["evidenceMap"] == uploaded, "export lacks accepted evidence")
    result.update(reviewed=job["reviewed"], provider=job["provider"], requests=len(uploaded),
                  originalTransfers=job["originals"], serverBytes=job["bytes"], clientBytes=totals.total(),
                  acceptedByKind=dict(totals), audioConsent=audio, usage=job["usage"],
                  elapsedMs=round(1000 * (time.monotonic() - started)))
    return path, result


def run():
    offline = OfflineOnly()
    sys.addaudithook(offline)
    with tempfile.TemporaryDirectory() as temp:
        base, state = Path(temp) / "photos", Path(temp) / "host"
        generate(base, "scale")
        rows = json.loads((base / "manifest.json").read_text())

        def fingerprints():
            return {p.name: hashlib.sha256(p.read_bytes()).digest() for p in base.iterdir()}

        before = fingerprints()
        with serve(state) as (qr, port):
            client = Client(qr, port)
            path, small = run_case(base, rows[:11], client, audio=False, interrupt=True)
            replaced = client.call("POST", path + "/action",
                                   dict(action="replace", asset="a001", other="a002"))
        with serve(state, port):
            saved = client.call("GET", path)
            require(saved["decisions"] == replaced["decisions"], "correction lost")
            picks = {d["asset"] for d in saved["decisions"] if d["pick"]}
            require("a001" not in picks and "a002" in picks, "replacement ignored")
            audio_path, sound = run_case(base, rows[:11], client, audio=True, interrupt=False)
            large_path, scale = run_case(base, rows, client, audio=False, interrupt=False)
            require(scale["reviewed"] == 110, "scale gap")
            for route in (path, audio_path, large_path):
                client.call("DELETE", route)
                client.call("GET", route, status=404)
            client.call("DELETE", "/v1/device")
            client.call("GET", path, status=401)
        require(before == fingerprints(), "fixture changed")
        require(offline.allowed == {"127.0.0.1"} and not offline.denied, "unexpected destination")
        return dict(mode="fixture HTTPS client and service", destinations=sorted(offline.allowed),
                    interruptedRecovered=True, persistedReplacement=True, small=small, audio=sound,
                    scale=scale, externalCalls=0, sourceHashesUnchanged=True)


if __name__ == "__main__":
    print(json.dumps(run(), indent=2))
