"""Private, single-worker Android milestone gateway."""
from collections import Counter
from contextlib import asynccontextmanager, closing, contextmanager
import hashlib
import hmac
import json
import os
import re
import secrets
import sqlite3
import time
from pathlib import Path
from tempfile import TemporaryFile
from threading import Lock
from uuid import UUID
from urllib.parse import urlsplit

import httpx
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

MAX_BYTES = 50_000_000
PRODUCTION_ROUTER = "https://speech-router.innosage.co:8443"
operations = Lock()
uploads_lock = Lock()
active_uploads = Counter()
fenced_uploads = set()
ERASURE_RECEIPT_SECONDS = 24 * 3600


def recorder_environment():
    environment = os.environ.get("RECORDER_ENVIRONMENT", "staging")
    if environment not in {"staging", "production"}:
        raise RuntimeError("Invalid Recorder Gateway environment")
    return environment


def production_router():
    if (os.environ.get("RECORDER_ROUTER_URL", "").removesuffix("/") != PRODUCTION_ROUTER
            or not os.environ.get("RECORDER_ROUTER_TOKEN")
            or os.environ.get("RECORDER_PILOT_TOKEN")):
        raise RuntimeError("Production Recorder Gateway requires the Production Router and a service credential, with pilot access disabled")
    return PRODUCTION_ROUTER


@contextmanager
def state_db():
    environment = recorder_environment()
    with closing(sqlite3.connect(Path(os.environ["RECORDER_DB"]))) as db:
        db.execute("BEGIN IMMEDIATE")
        if not db.execute("SELECT 1 FROM sqlite_schema WHERE name='recorder_environment'").fetchone():
            if environment == "production" and db.execute(
                "SELECT 1 FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*'"
            ).fetchone():
                raise RuntimeError("Production Recorder Gateway requires its own new or Production-marked state")
            db.execute("CREATE TABLE recorder_environment (id INTEGER PRIMARY KEY CHECK(id=1), name TEXT NOT NULL)")
            db.execute("INSERT INTO recorder_environment VALUES (1, ?)", (environment,))
        if db.execute("SELECT name FROM recorder_environment WHERE id=1").fetchone() != (environment,):
            raise RuntimeError("Recorder Gateway state belongs to a different environment")
        db.execute("""CREATE TABLE IF NOT EXISTS guest_erasures (
            digest TEXT PRIMARY KEY, requested_at INTEGER NOT NULL, completed_at INTEGER
        )""")
        db.commit()
        yield db


def guest_digest(token):
    # Keep existing Staging identities stable, including pilot-created jobs.
    material = f"recorder-production-v1:{token}" if recorder_environment() == "production" else token
    return hashlib.sha256(material.encode()).hexdigest()


@asynccontextmanager
async def lifespan(_app):
    if recorder_environment() == "production":
        production_router()
        with state_db():
            pass
    yield


app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)


@app.head("/internal/recorder/environment")
def gateway_environment():
    return Response(status_code=204, headers={
        "X-Recorder-Environment": recorder_environment(), "Cache-Control": "no-store",
    })


def identity(request, db):
    supplied = request.headers.get("authorization", "")
    if not supplied.startswith("Bearer ") or len(supplied) > 256:
        raise HTTPException(401, "Unauthorized")
    token = supplied[7:]
    digest = guest_digest(token)
    db.execute("CREATE TABLE IF NOT EXISTS guests (digest TEXT PRIMARY KEY)")
    if db.execute("SELECT 1 FROM guest_erasures WHERE digest=?", (digest,)).fetchone():
        raise HTTPException(401, "Unauthorized")
    registered = db.execute("SELECT 1 FROM guests WHERE digest=?", (digest,)).fetchone()
    if registered is None:
        pilot = os.environ.get("RECORDER_PILOT_TOKEN", "") if recorder_environment() == "staging" else ""
        if len(pilot) < 32 or not hmac.compare_digest(token, pilot):
            raise HTTPException(401, "Unauthorized")
    return "recorder_free_v1_" + digest


@app.post("/v1/guests")
def create_guest():
    token = secrets.token_urlsafe(32)
    with state_db() as db:
        db.execute("CREATE TABLE IF NOT EXISTS guests (digest TEXT PRIMARY KEY)")
        db.execute("BEGIN IMMEDIATE")
        if db.execute("SELECT COUNT(*) FROM guests").fetchone()[0] >= 1000:
            raise HTTPException(503, "Guest registration capacity reached")
        db.execute("INSERT INTO guests VALUES (?)", (guest_digest(token),))
        db.commit()
    return {"token": token, "environment": recorder_environment()}


def begin_upload(request):
    with operations, state_db() as db:
        account = identity(request, db)
        with uploads_lock:
            active_uploads[account] += 1
        return account


def finish_upload(account):
    with uploads_lock:
        active_uploads[account] -= 1
        if not active_uploads[account]:
            del active_uploads[account]
            fenced_uploads.discard(account)


def send_guest_erasure(token):
    try:
        with router_client() as router:
            response = router.post("/internal/v1/recorder/guest-erasure",
                                   headers=bearer(os.environ["RECORDER_ROUTER_TOKEN"]),
                                   json={"guestToken": token})
        return response.status_code == 200 and response.json() == {"state": "erased"}
    except (httpx.HTTPError, ValueError):
        return False


@app.post("/v1/guests/erase")
def erase_guest(request: Request):
    supplied = request.headers.get("authorization", "")
    if not supplied.startswith("Bearer ") or re.fullmatch(r"[A-Za-z0-9_-]{43}", supplied[7:]) is None:
        raise HTTPException(401, "Unauthorized")
    token = supplied[7:]
    digest = guest_digest(token)
    account = "recorder_free_v1_" + digest
    now = int(time.time())
    with operations, state_db() as db:
        db.execute("PRAGMA secure_delete=ON")
        db.execute("DELETE FROM guest_erasures WHERE completed_at <= ?", (now - ERASURE_RECEIPT_SECONDS,))
        db.execute("CREATE TABLE IF NOT EXISTS guests (digest TEXT PRIMARY KEY)")
        previous = db.execute("SELECT completed_at FROM guest_erasures WHERE digest=?", (digest,)).fetchone()
        if previous and previous[0] is not None:
            db.commit()
            return {"state": "erased"}
        stored_tables = [
            table for table in ("transcripts", "operations")
            if db.execute("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?", (table,)).fetchone()
        ]
        if previous is None and db.execute("SELECT 1 FROM guests WHERE digest=?", (digest,)).fetchone() is None:
            if recorder_environment() != "production":
                raise HTTPException(401, "Unauthorized")
            if not any(db.execute(f"SELECT 1 FROM {table} WHERE account=? LIMIT 1", (account,)).fetchone()
                       for table in stored_tables):
                db.commit()
                return JSONResponse({"state": "no-active-guest"}, status_code=410)
        db.execute("INSERT OR IGNORE INTO guest_erasures(digest, requested_at) VALUES (?, ?)", (digest, now))
        db.execute("DELETE FROM guests WHERE digest=?", (digest,))
        for table in stored_tables:
            db.execute(f"DELETE FROM {table} WHERE account=?", (account,))
        db.commit()
        with uploads_lock:
            if active_uploads[account]:
                fenced_uploads.add(account)

    if not send_guest_erasure(token):
        return pending_erasure()
    with operations, state_db() as db:
        with uploads_lock:
            if active_uploads[account]:
                return pending_erasure()
        checkpoint_busy, _, _ = db.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()
        if checkpoint_busy:
            return pending_erasure()
        db.execute("UPDATE guest_erasures SET completed_at=COALESCE(completed_at, ?) WHERE digest=?",
                   (int(time.time()), digest))
        db.commit()
    return {"state": "erased"}


def pending_erasure():
    return Response('{"state":"pending"}', status_code=202, media_type="application/json")


def router_client():
    address = production_router() if recorder_environment() == "production" else os.environ["RECORDER_ROUTER_URL"]
    url = urlsplit(address)
    if recorder_environment() == "staging" and url.hostname == urlsplit(PRODUCTION_ROUTER).hostname:
        raise RuntimeError("Staging Recorder Gateway cannot use the Production Router")
    if url.scheme != "https" and not (
        url.scheme == "http" and url.hostname in {"127.0.0.1", "::1", "localhost"}
    ):
        raise RuntimeError("Speech Router requires HTTPS or a loopback transport")
    return httpx.Client(base_url=address, timeout=45, trust_env=False)


def checked(response):
    if response.is_error:
        raise HTTPException(
            response.status_code if response.status_code in {409, 413, 422, 503} else 502,
            "Speech service could not process the request",
        )
    return response


def bearer(token):
    return {"Authorization": f"Bearer {token}"}


def speaker_result(router, path, headers, status):
    result = status.get("speakerLabeling")
    if result is None:
        return None
    result = dict(result)
    if result["status"] == "completed":
        response = router.get(path + "/speakers", headers=headers)
        if response.status_code in {404, 409}:
            try:
                detail = response.json()
            except ValueError:
                detail = None
            missing = {404: "session_not_found", 409: "speaker_result_unavailable"}
            if isinstance(detail, dict) and detail.get("error") == missing[response.status_code]:
                return {"requested": True, "status": "unavailable"}
        payload = checked(response).json()
        lines = []
        for segment, annotation in zip(payload["segments"], payload["annotations"], strict=True):
            label = annotation["speaker"]
            speaker = "Unknown speaker" if label == "SPEAKER_UNKNOWN" else "Speaker " + str(int(label.removeprefix("SPEAKER_")))
            start = segment["start_ms"] / 1000
            lines.append(f"[{int(start // 60):02d}:{start % 60:06.3f}] {speaker}: {segment['text']}")
        result["transcript"] = "\n".join(lines)
    return result


def job(request, operation, source=None, length=0, digest=None, identify_speakers=None):
    with operations, state_db() as db:
        account = identity(request, db)
        db.execute("""CREATE TABLE IF NOT EXISTS transcripts (
            account TEXT, operation TEXT, text TEXT, PRIMARY KEY(account, operation)
        )""")
        if "speaker_result" not in {row[1] for row in db.execute("PRAGMA table_info(transcripts)")}:
            db.execute("ALTER TABLE transcripts ADD COLUMN speaker_result TEXT")
        db.execute("""CREATE TABLE IF NOT EXISTS operations (
            account TEXT, operation TEXT, deadline INTEGER,
            identify_speakers INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(account, operation)
        )""")
        if "identify_speakers" not in {row[1] for row in db.execute("PRAGMA table_info(operations)")}:
            db.execute("ALTER TABLE operations ADD COLUMN identify_speakers INTEGER NOT NULL DEFAULT 0")
        existing = db.execute(
            "SELECT deadline, identify_speakers FROM operations WHERE account=? AND operation=?", (account, operation)
        ).fetchone()
        if existing and identify_speakers is not None and bool(existing[1]) != identify_speakers:
            raise HTTPException(409, "This transcription already uses a different speaker setting")
        saved = db.execute(
            "SELECT text, speaker_result FROM transcripts WHERE account=? AND operation=?", (account, operation)
        ).fetchone()
        if saved:
            if not saved[0].strip():
                if existing and time.time() >= existing[0]:
                    return {"state": "EXPIRED", "provider": "edge-speech"}
                # Older Recorder clients already recognize this failure envelope.
                raise HTTPException(502, "Speech service returned an empty transcript")
            return {"state": "COMPLETED", "provider": "edge-speech", "transcript": saved[0],
                    "speakerLabeling": json.loads(saved[1]) if saved[1] else None}
        # A status read must not reserve a default-mode job before its upload arrives.
        if existing is None and source is None:
            db.commit()
            return {"state": "RESERVED", "provider": "edge-speech"}
        if existing is None:
            deadline = int(time.time()) + 3600
            db.execute("INSERT INTO operations (account, operation, deadline, identify_speakers) VALUES (?, ?, ?, ?)",
                       (account, operation, deadline, int(bool(identify_speakers))))
            db.commit()
            existing = (deadline, bool(identify_speakers))
        deadline, identify_speakers = existing[0], bool(existing[1])
        if time.time() >= deadline:
            return {"state": "EXPIRED", "provider": "edge-speech"}
        router_key = f"recorder-transcription-v2-{deadline}-{operation}"
        try:
            with router_client() as router:
                response = router.post(
                    "/internal/v1/sessions/reserve",
                    headers=bearer(os.environ["RECORDER_ROUTER_TOKEN"]),
                    json={"accountId": account, "idempotencyKey": router_key, "profile": "free_guest_v1",
                          "diarization": {"enabled": identify_speakers}},
                )
                if response.status_code in {400, 409} and response.json().get("error") in {
                    "free_expired", "recovery_missing", "invalid_idempotency_key"
                }:
                    return {"state": "EXPIRED", "provider": "edge-speech"}
                if response.status_code == 422 and response.json().get("error") == "speaker_unavailable":
                    raise HTTPException(422, {"code": "SPEAKER_UNAVAILABLE",
                        "message": "Speaker identification is unavailable. You can turn it off and start a new transcription."})
                reservation = checked(response).json()
                path = f"/v1/sessions/{reservation['sessionId']}"
                headers = bearer(reservation["controlCapability"])
                status = checked(router.get(path, headers=headers)).json()
                if status["state"] == "RESERVED" and source is not None:
                    upload = {
                        **bearer(reservation["uploadCapability"]),
                        "Content-Type": "audio/mp4",
                        "Content-Length": str(length),
                        "X-Content-SHA256": digest,
                    }
                    checked(router.post(
                        path + "/upload", headers=upload,
                        content=iter(lambda: source.read(256 * 1024), b""),
                    ))
                    status = checked(router.get(path, headers=headers)).json()
                if status["state"] != "COMPLETED":
                    return {"state": status["state"], "provider": "edge-speech", "speakerLabeling": status.get("speakerLabeling")}
                transcript = checked(router.get(path + "/transcript", headers=headers)).text
                no_speech = not transcript.strip()
                speakers = speaker_result(router, path, headers, status) if identify_speakers and not no_speech else None
                db.execute("INSERT INTO transcripts (account, operation, text, speaker_result) VALUES (?, ?, ?, ?)",
                           (account, operation, transcript, json.dumps(speakers) if speakers else None))
                db.commit()
                try:
                    router.post(path + "/cleanup", headers=headers).raise_for_status()
                except httpx.HTTPError:
                    # Router lease expiry can retire the upstream artifact.
                    pass
                if no_speech:
                    raise HTTPException(502, "Speech service returned an empty transcript")
                return {"state": "COMPLETED", "provider": "edge-speech", "transcript": transcript, "speakerLabeling": speakers}
        except httpx.RequestError:
            raise HTTPException(503, "Speech service temporarily unavailable") from None




@app.get("/v1/jobs/{operation}")
def status(operation: UUID, request: Request):
    return job(request, str(operation))


@app.put("/v1/jobs/{operation}")
async def submit(operation: UUID, request: Request):
    account = await run_in_threadpool(begin_upload, request)
    try:
        speaker_values = request.headers.getlist("x-identify-speakers")
        if len(speaker_values) > 1 or (speaker_values and speaker_values[0] not in {"true", "false"}):
            raise HTTPException(400, "Invalid speaker setting")
        identify_speakers = speaker_values == ["true"]
        if request.headers.get("content-type") != "audio/mp4":
            raise HTTPException(415, "Expected M4A audio")
        with TemporaryFile() as source:
            digest = hashlib.sha256()
            length = 0
            async for chunk in request.stream():
                with uploads_lock:
                    if account in fenced_uploads:
                        raise HTTPException(401, "Unauthorized")
                length += len(chunk)
                if length > MAX_BYTES:
                    raise HTTPException(413, "M4A exceeds the Free size limit")
                digest.update(chunk)
                source.write(chunk)
            if not length:
                raise HTTPException(400, "Empty recording")
            source.seek(0)
            return await run_in_threadpool(job, request, str(operation), source, length, digest.hexdigest(), identify_speakers)
    finally:
        finish_upload(account)
