"""Run the CLI as a child and exercise a synthetic job on a pinned loopback connection."""

import base64
import hashlib
import http.client
import json
import os
import ssl
import subprocess
import sys
import tempfile
import time
import uuid
from contextlib import contextmanager
from io import BytesIO
from pathlib import Path
from urllib.parse import urlsplit

from PIL import Image


def check(condition):
    if not condition:
        raise RuntimeError("Local smoke failed")


@contextmanager
def launch(root, port=0):
    target = root / "pair.json"
    command = [sys.executable, "-B", "-m", "backend.server", "--state", str(root / "state"),
               "--host", "127.0.0.1", "--port", str(port), "--mode", "fixture",
               "--qr-file", str(target)]
    env = {"TMPDIR": str(root), "PATH": os.defpath}
    with subprocess.Popen(command, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE) as child:
        try:
            until = time.monotonic() + 8
            while not target.exists() and child.poll() is None and time.monotonic() < until:
                time.sleep(0.02)
            check(target.exists() and (target.stat().st_mode & 0o777) == 0o600)
            qr = json.loads(target.read_bytes())
            check(qr["mode"] == "fixture" and qr["provider"] == "Offline replay")
            yield qr
        finally:
            child.terminate()
            try:
                out, err = child.communicate(timeout=5)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()
                raise RuntimeError("Shutdown timed out") from None
            check(child.returncode == 0 and not err and not target.exists())
            check(out == b"Weekend Curator ready (Offline replay). Pair within five minutes.\n")


def run():
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        token = None

        def call(method, path, body=None):
            context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
            context.check_hostname = False
            context.verify_mode = ssl.CERT_NONE  # Verify the separately provisioned pin below.
            client = http.client.HTTPSConnection("127.0.0.1", port, context=context, timeout=5)
            try:
                client.connect()
                check(hashlib.sha256(client.sock.getpeercert(True)).hexdigest() == pin)
                headers = {"Content-Type": "application/json"}
                if token:
                    headers["Authorization"] = "Bearer " + token
                client.request(method, path, json.dumps(body) if body else None, headers)
                response = client.getresponse()
                check(response.status == 200)
                return json.loads(response.read())
            finally:
                client.close()

        with launch(root) as qr:
            port, pin = urlsplit(qr["origin"]).port, qr["pin"]
            check(qr["origin"] == f"https://127.0.0.1:{port}")
            check(call("GET", "/health")["mode"] == "fixture")
            token = call("POST", "/v1/pair", {k: qr[k] for k in ("challenge", "origin")})["token"]
            check(not (root / "pair.json").exists())
            asset = dict(id="a001", day=0, minute=15, kind="photo", durationMs=0, available=True)
            body = dict(id=str(uuid.uuid4()), assets=[asset], audio=False)
            job = call("POST", "/v1/jobs", body)
            path = "/v1/jobs/" + job["id"]
            preview = BytesIO()
            Image.new("RGB", (40, 40), "yellow").save(preview, format="JPEG")
            upload = dict(request=job["requests"][0]["id"],
                          data=[base64.b64encode(preview.getvalue()).decode()])
            state = call("POST", path + "/evidence", upload)
            check(state["status"] == "complete" and state["reviewed"] == 1)
            check(state["usage"]["usd"] == state["audioBytes"] == state["originals"] == 0)
        with launch(root, port) as qr:
            check(qr["pin"] == pin)
            check(call("GET", path + "/export")["decisions"] == state["decisions"])
            check(call("DELETE", path)["deleted"])
            check(call("DELETE", "/v1/device")["revoked"])
    print("PASS fixture HTTPS, pin, pair, preview, restart, export, delete, revoke")


if __name__ == "__main__":
    try:
        run()
    except Exception:
        sys.exit("Local fixture smoke failed.")
