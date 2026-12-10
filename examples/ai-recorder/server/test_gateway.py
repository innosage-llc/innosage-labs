import os
import json
import sqlite3
import hashlib
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

import httpx
from fastapi.testclient import TestClient

import gateway


class GatewayTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.env = patch.dict(os.environ, {
            "RECORDER_DB": str(Path(self.temp.name) / "state.sqlite3"),
            "RECORDER_ENVIRONMENT": "staging",
            "RECORDER_PILOT_TOKEN": "synthetic-pilot-token-" + "x" * 32,
            "RECORDER_ROUTER_TOKEN": "synthetic-service-token",
        })
        self.env.start()
        self.addCleanup(self.env.stop)
        self.client = TestClient(gateway.app)
        self.headers = {
            "Authorization": "Bearer " + os.environ["RECORDER_PILOT_TOKEN"],
            "Content-Type": "audio/mp4",
        }
        self.uploads = 0
        self.cleanups = 0
        self.transcript = "Synthetic original transcript"
        self.reserved_modes = []
        self.speaker_status = None
        self.speaker_response = None
        self.speaker_fetches = 0
        self.speaker_unavailable = False
        self.state = "RESERVED"
        self.fail_reserve = False
        self.lose_upload_response = False

        def route(request):
            path = request.url.path
            if self.fail_reserve:
                raise httpx.ConnectError("synthetic disconnect")
            if path.endswith("/reserve"):
                self.assertEqual(request.headers["Authorization"], "Bearer synthetic-service-token")
                mode = json.loads(request.content)["diarization"]["enabled"]
                self.reserved_modes.append(mode)
                if mode and self.speaker_unavailable:
                    return httpx.Response(422, json={"error": "speaker_unavailable"})
                return httpx.Response(200, json={
                    "sessionId": "synthetic", "controlCapability": "control",
                    "uploadCapability": "upload",
                })
            if path.endswith("/upload"):
                self.assertEqual(request.headers["Authorization"], "Bearer upload")
                self.assertEqual(request.read(), b"synthetic-audio")
                self.uploads += 1
                self.state = "PROCESSING"
                if self.lose_upload_response:
                    raise httpx.ReadTimeout("synthetic lost response")
                return httpx.Response(200, json={"state": self.state})
            if path.endswith("/speakers"):
                self.speaker_fetches += 1
                if self.speaker_response is not None:
                    return self.speaker_response
                return httpx.Response(200, json={
                    "segments": [{"start_ms": 0, "text": "First voice"}, {"start_ms": 1500, "text": "Second voice"}],
                    "annotations": [{"speaker": "SPEAKER_01"}, {"speaker": "SPEAKER_UNKNOWN"}],
                })
            if path.endswith("/transcript"):
                return httpx.Response(200, text=self.transcript)
            if path.endswith("/cleanup"):
                self.cleanups += 1
                return httpx.Response(200, json={"state": "CLEANED"})
            result = {"state": self.state}
            if self.speaker_status:
                result["speakerLabeling"] = {"requested": True, "status": self.speaker_status, "warning": None}
            return httpx.Response(200, json=result)

        self.router = patch.object(gateway, "router_client", lambda: httpx.Client(
            transport=httpx.MockTransport(route), base_url="http://router.test"
        ))
        self.router.start()
        self.addCleanup(self.router.stop)

    def production_config(self):
        return {
            "RECORDER_ENVIRONMENT": "production",
            "RECORDER_DB": str(Path(self.temp.name) / "production.sqlite3"),
            "RECORDER_ROUTER_URL": gateway.PRODUCTION_ROUTER,
            "RECORDER_PILOT_TOKEN": "",
        }

    def test_upload_revalidates_guest_after_body_read_before_work(self):
        token = self.client.post("/v1/guests").json()["token"]
        operation = "/v1/jobs/" + str(uuid4())
        headers = {"Authorization": "Bearer " + token, "Content-Type": "audio/mp4"}
        def audio_body():
            yield b"synthetic-"
            with gateway.state_db() as db:
                db.execute("DELETE FROM guests WHERE digest=?", (gateway.guest_digest(token),))
                db.commit()
            yield b"audio"

        response = self.client.put(operation, headers=headers, content=audio_body())
        self.assertEqual(response.status_code, 401)
        self.assertEqual(self.reserved_modes, [])
        self.assertEqual(self.uploads, 0)
        self.assertEqual(self.client.get(operation, headers=headers).status_code, 401)

    def test_guest_erasure_is_scoped_and_retries_the_same_durable_intent(self):
        guest = self.client.post("/v1/guests").json()["token"]
        other = self.client.post("/v1/guests").json()["token"]
        owner_headers = {"Authorization": "Bearer " + guest, "Content-Type": "audio/mp4"}
        other_headers = {"Authorization": "Bearer " + other, "Content-Type": "audio/mp4"}
        owner_job = "/v1/jobs/" + str(uuid4())
        other_job = "/v1/jobs/" + str(uuid4())
        self.state = "COMPLETED"
        for url, headers in ((owner_job, owner_headers), (other_job, other_headers)):
            self.assertEqual(self.client.put(url, headers=headers, content=b"synthetic-audio").status_code, 200)
        with patch.object(gateway, "send_guest_erasure", side_effect=[False, True]) as send:
            self.assertEqual(self.client.post("/v1/guests/erase", headers=owner_headers).status_code, 202)
            self.assertEqual(self.client.get(owner_job, headers=owner_headers).status_code, 401)
            self.assertEqual(self.client.get(other_job, headers=other_headers).json()["transcript"],
                             "Synthetic original transcript")
            response = self.client.post("/v1/guests/erase", headers=owner_headers)
            self.assertEqual((response.status_code, response.json()), (200, {"state": "erased"}))
            self.assertEqual(self.client.post("/v1/guests/erase", headers=owner_headers).status_code, 200)
            self.assertEqual([call.args for call in send.call_args_list], [(guest,), (guest,)])
        with gateway.state_db() as db:
            self.assertEqual(db.execute("SELECT account FROM transcripts").fetchall(),
                             [("recorder_free_v1_" + gateway.guest_digest(other),)])
        self.assertEqual(self.client.post("/v1/guests/erase", headers=self.headers).status_code, 401)

    def test_production_erasure_receipt_expiry_recovers_without_claiming_erasure(self):
        with patch.dict(os.environ, self.production_config()), TestClient(gateway.app) as production:
            token = production.post("/v1/guests").json()["token"]
            other = production.post("/v1/guests").json()["token"]
            headers = gateway.bearer(token)
            operation = "/v1/jobs/" + str(uuid4())
            with patch.object(gateway, "send_guest_erasure", return_value=True) as erase:
                with patch.object(gateway.time, "time", return_value=1000):
                    production.post("/v1/guests/erase", headers=headers)
                with patch.object(gateway.time, "time", return_value=1000 + gateway.ERASURE_RECEIPT_SECONDS):
                    result = production.post("/v1/guests/erase", headers=headers)
                    self.assertEqual((result.status_code, result.json()), (410, {"state": "no-active-guest"}))
                    unknown = production.post("/v1/guests/erase", headers=gateway.bearer("a" * 43))
                    self.assertEqual((unknown.status_code, unknown.json()), (410, {"state": "no-active-guest"}))
                erase.assert_called_once_with(token)
            self.assertEqual(production.post("/v1/guests/erase", headers=gateway.bearer("bad")).status_code, 401)
            self.assertEqual(production.get(operation, headers=headers).status_code, 401)
            self.assertEqual(production.get(operation, headers=gateway.bearer(other)).status_code, 200)

    def test_guest_erasure_waits_for_stream_to_close_before_completion(self):
        from types import SimpleNamespace
        guest = self.client.post("/v1/guests").json()["token"]
        headers = {"authorization": "Bearer " + guest, "Content-Type": "audio/mp4"}
        operation = "/v1/jobs/" + str(uuid4())
        def audio_body():
            yield b"synthetic-"
            pending = gateway.erase_guest(SimpleNamespace(headers=headers))
            self.assertEqual(pending.status_code, 202)
            yield b"audio"

        with patch.object(gateway, "send_guest_erasure", return_value=True):
            response = self.client.put(operation, headers=headers, content=audio_body())
            self.assertEqual(response.status_code, 401)
            self.assertEqual(self.client.post("/v1/guests/erase", headers=headers).json(),
                             {"state": "erased"})
        self.assertEqual(self.reserved_modes, [])
        self.assertEqual(self.uploads, 0)

    def test_production_uses_separate_state_and_rejects_staging_credentials(self):
        identity = self.client.head("/internal/recorder/environment")
        self.assertEqual(identity.status_code, 204)
        self.assertEqual(identity.headers["X-Recorder-Environment"], "staging")
        stage_guest = self.client.post("/v1/guests").json()["token"]
        stage_digest = gateway.guest_digest(stage_guest)
        operation = "/v1/jobs/" + str(uuid4())
        with patch.dict(os.environ, self.production_config()), TestClient(gateway.app) as production:
            identity = production.head("/internal/recorder/environment")
            self.assertEqual(identity.status_code, 204)
            self.assertEqual(identity.headers["X-Recorder-Environment"], "production")
            self.assertNotEqual(gateway.guest_digest(stage_guest), stage_digest)
            self.assertEqual(production.get(operation, headers=gateway.bearer(stage_guest)).status_code, 401)
            self.assertEqual(production.get(operation, headers=self.headers).status_code, 401)
            provisioned = production.post("/v1/guests").json()
            self.assertEqual(provisioned["environment"], "production")
            production_guest = provisioned["token"]
            production_headers = {**gateway.bearer(production_guest), "Content-Type": "audio/mp4"}
            self.assertEqual(production.get(operation, headers=production_headers).json()["state"], "RESERVED")
            self.assertEqual(production.put(operation, headers=production_headers, content=b"synthetic-audio").status_code, 200)
            self.state = "COMPLETED"
            self.assertEqual(production.get(operation, headers=production_headers).json()["transcript"], "Synthetic original transcript")
            self.assertEqual(self.uploads, 1)
        self.assertEqual(self.client.get(operation, headers=gateway.bearer(production_guest)).status_code, 401)
        self.assertEqual(self.client.get(operation, headers=gateway.bearer(stage_guest)).json()["state"], "RESERVED")

    def test_production_startup_rejects_wrong_router_pilot_and_staging_database(self):
        staging_db = os.environ["RECORDER_DB"]
        self.client.post("/v1/guests").raise_for_status()
        legacy_db = str(Path(self.temp.name) / "legacy.sqlite3")
        with sqlite3.connect(legacy_db) as db:
            db.execute("CREATE TABLE guests (digest TEXT PRIMARY KEY)")
        for invalid in (
            {"RECORDER_ROUTER_URL": "https://rd.innosage.co:8443"},
            {"RECORDER_ROUTER_TOKEN": ""},
            {"RECORDER_PILOT_TOKEN": "x" * 40},
            {"RECORDER_DB": staging_db},
            {"RECORDER_DB": legacy_db},
        ):
            with self.subTest(invalid=tuple(invalid)), patch.dict(os.environ, {**self.production_config(), **invalid}):
                with self.assertRaises(RuntimeError), TestClient(gateway.app):
                    self.fail("Production started with a conflicting configuration")

    def test_speaker_choice_survives_status_reads_and_conflicting_retries_reject(self):
        path = "/v1/jobs/" + str(uuid4())
        self.client.get(path, headers=self.headers)
        self.assertEqual(self.reserved_modes, [])
        headers = {**self.headers, "X-Identify-Speakers": "true"}
        self.client.put(path, headers=headers, content=b"synthetic-audio")
        self.client.get(path, headers=self.headers)
        self.assertEqual(self.reserved_modes, [True, True])
        response = self.client.put(path, headers=self.headers, content=b"synthetic-audio")
        self.assertEqual(response.status_code, 409)
        self.assertEqual(self.uploads, 1)

    def test_attribution_is_cached_with_plain_original_and_explicit_unknown(self):
        path = "/v1/jobs/" + str(uuid4())
        headers = {**self.headers, "X-Identify-Speakers": "true"}
        self.client.put(path, headers=headers, content=b"synthetic-audio")
        self.state, self.speaker_status = "COMPLETED", "completed"
        completed = self.client.get(path, headers=self.headers).json()
        self.assertEqual(completed["transcript"], "Synthetic original transcript")
        self.assertIn("Speaker 1: First voice", completed["speakerLabeling"]["transcript"])
        self.assertIn("Unknown speaker: Second voice", completed["speakerLabeling"]["transcript"])
        self.fail_reserve = True
        self.assertEqual(self.client.get(path, headers=self.headers).json(), completed)

    def test_fresh_guest_single_two_and_disabled_preserve_the_request_and_cached_original(self):
        guest = self.client.post("/v1/guests").json()["token"]
        for enabled, speakers in [(True, ["SPEAKER_01"]), (True, ["SPEAKER_01", "SPEAKER_02"]), (False, [])]:
            path = "/v1/jobs/" + str(uuid4())
            headers = {**gateway.bearer(guest), "Content-Type": "audio/mp4", "X-Identify-Speakers": str(enabled).lower()}
            self.state, self.speaker_status = "RESERVED", None
            self.client.put(path, headers=headers, content=b"synthetic-audio").raise_for_status()
            self.assertEqual(self.reserved_modes[-1], enabled)
            self.state, self.speaker_status = "COMPLETED", "completed"
            self.speaker_response = httpx.Response(200, json={
                "segments": [{"start_ms": i * 1000, "text": "Spoken."} for i in range(len(speakers))],
                "annotations": [{"speaker": speaker} for speaker in speakers],
            })
            before = self.speaker_fetches
            result = self.client.get(path, headers=headers).json()
            self.assertEqual(self.speaker_fetches - before, int(enabled))
            self.assertEqual(result["transcript"], "Synthetic original transcript")
            if enabled:
                self.assertEqual(result["speakerLabeling"]["transcript"].splitlines(), [
                    f"[00:0{i}.000] Speaker {i + 1}: Spoken." for i in range(len(speakers))
                ])
            else:
                self.assertIsNone(result["speakerLabeling"])
            self.assertEqual(self.client.get(path, headers=headers).json(), result)

    def test_missing_speaker_sidecar_keeps_asr_and_transient_failure_retries_the_same_job(self):
        path = "/v1/jobs/" + str(uuid4())
        headers = {**self.headers, "X-Identify-Speakers": "true"}
        self.client.put(path, headers=headers, content=b"synthetic-audio").raise_for_status()
        self.state, self.speaker_status = "COMPLETED", "completed"
        self.speaker_response = httpx.Response(409, json={"error": "transcript_not_ready"})
        self.assertEqual(self.client.get(path, headers=headers).status_code, 409)
        self.speaker_response = httpx.Response(409, json={"error": "speaker_result_unavailable"})
        result = self.client.get(path, headers=headers).json()
        self.assertEqual(result["speakerLabeling"], {"requested": True, "status": "unavailable"})
        self.assertEqual(result["transcript"], "Synthetic original transcript")
        self.assertEqual(self.client.get(path, headers=headers).json(), result)

    def test_unavailable_speakers_allow_explicit_new_plain_operation(self):
        self.speaker_unavailable = True
        path = "/v1/jobs/" + str(uuid4())
        response = self.client.put(path, headers={**self.headers, "X-Identify-Speakers": "true"}, content=b"synthetic-audio")
        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json()["detail"]["code"], "SPEAKER_UNAVAILABLE")
        self.assertEqual(self.uploads, 0)
        new_path = "/v1/jobs/" + str(uuid4())
        self.assertEqual(self.client.put(new_path, headers=self.headers, content=b"synthetic-audio").status_code, 200)
        self.assertEqual(self.reserved_modes, [True, False])
        self.assertEqual(self.uploads, 1)

    def test_previous_database_preserves_existing_plain_transcript(self):
        operation = str(uuid4())
        token = os.environ["RECORDER_PILOT_TOKEN"]
        account = "recorder_free_v1_" + hashlib.sha256(token.encode()).hexdigest()
        with gateway.closing(sqlite3.connect(os.environ["RECORDER_DB"])) as db:
            db.execute("CREATE TABLE operations (account TEXT, operation TEXT, deadline INTEGER, PRIMARY KEY(account, operation))")
            db.execute("CREATE TABLE transcripts (account TEXT, operation TEXT, text TEXT, PRIMARY KEY(account, operation))")
            db.execute("INSERT INTO operations VALUES (?, ?, ?)", (account, operation, 9_999_999_999))
            db.execute("INSERT INTO transcripts VALUES (?, ?, ?)", (account, operation, "Earlier original"))
            db.commit()
        path = "/v1/jobs/" + operation
        self.fail_reserve = True
        self.assertEqual(self.client.get(path, headers=self.headers).json()["transcript"], "Earlier original")
        self.assertEqual(self.client.get(path, headers=self.headers).status_code, 200)
        self.assertEqual(self.reserved_modes, [])

    def test_guest_tokens_are_registered_and_isolated(self):
        first = self.client.post("/v1/guests").json()["token"]
        second = self.client.post("/v1/guests").json()["token"]
        self.assertNotEqual(first, second)
        path = "/v1/jobs/" + str(uuid4())
        self.client.put(path, headers={**self.headers, "Authorization": "Bearer " + first}, content=b"synthetic-audio")
        self.state = "COMPLETED"
        self.client.get(path, headers={"Authorization": "Bearer " + first})
        self.state = "RESERVED"
        result = self.client.get(path, headers={"Authorization": "Bearer " + second})
        self.assertEqual(result.json()["state"], "RESERVED")
        self.assertNotIn("transcript", result.json())
        self.assertEqual(self.client.get(path, headers={"Authorization": "Bearer " + "unknown" * 10}).status_code, 401)

    def test_auth_and_invalid_source_reject_before_provider(self):
        path = "/v1/jobs/" + str(uuid4())
        self.assertEqual(self.client.get(path).status_code, 401)
        self.assertEqual(self.client.put(path, headers=self.headers, content=b"").status_code, 400)
        self.assertEqual(self.uploads, 0)

    def test_resume_does_not_resubmit_and_persists_original(self):
        path = "/v1/jobs/" + str(uuid4())
        first = self.client.put(path, headers=self.headers, content=b"synthetic-audio")
        self.assertEqual(first.json()["state"], "PROCESSING")
        self.client.put(path, headers=self.headers, content=b"synthetic-audio")
        self.assertEqual(self.uploads, 1)
        self.state = "COMPLETED"
        completed = self.client.get(path, headers=self.headers)
        self.assertEqual(completed.json()["transcript"], "Synthetic original transcript")
        self.fail_reserve = True
        self.assertEqual(self.client.get(path, headers=self.headers).json(), completed.json())

    def test_empty_completed_result_is_terminal_and_cleans_up_without_reupload(self):
        path = "/v1/jobs/" + str(uuid4())
        self.client.put(path, headers=self.headers, content=b"synthetic-audio")
        self.state = "COMPLETED"
        self.transcript = " "
        result = self.client.get(path, headers=self.headers)
        self.assertEqual(result.status_code, 502)
        self.assertEqual(result.json(), {"detail": "Speech service returned an empty transcript"})
        self.assertEqual(self.cleanups, 1)
        self.fail_reserve = True
        self.assertEqual(self.client.get(path, headers=self.headers).json(), result.json())
        self.assertEqual(self.uploads, 1)
        self.assertEqual(self.cleanups, 1)

    def test_lost_upload_response_recovers_without_resubmission(self):
        path = "/v1/jobs/" + str(uuid4())
        self.lose_upload_response = True
        self.assertEqual(self.client.put(path, headers=self.headers, content=b"synthetic-audio").status_code, 503)
        self.lose_upload_response = False
        self.assertEqual(self.client.put(path, headers=self.headers, content=b"synthetic-audio").json()["state"], "PROCESSING")
        self.assertEqual(self.uploads, 1)

    def test_expired_operation_requires_explicit_new_id(self):
        path = "/v1/jobs/" + str(uuid4())
        self.client.put(path, headers=self.headers, content=b"synthetic-audio")
        with patch.object(gateway.time, "time", return_value=9_999_999_999):
            result = self.client.put(path, headers=self.headers, content=b"synthetic-audio")
        self.assertEqual(result.json()["state"], "EXPIRED")
        self.assertEqual(self.uploads, 1)

    def test_failed_upstream_upload_is_visible(self):
        path = "/v1/jobs/" + str(uuid4())
        self.client.put(path, headers=self.headers, content=b"synthetic-audio")
        self.state = "FAILED"
        self.assertEqual(self.client.get(path, headers=self.headers).json()["state"], "FAILED")
        self.assertEqual(self.uploads, 1)

    def test_disconnect_is_retryable_with_same_operation(self):
        path = "/v1/jobs/" + str(uuid4())
        self.fail_reserve = True
        self.assertEqual(self.client.put(path, headers=self.headers, content=b"synthetic-audio").status_code, 503)
        self.fail_reserve = False
        self.assertEqual(self.client.put(path, headers=self.headers, content=b"synthetic-audio").status_code, 200)
        self.assertEqual(self.uploads, 1)


if __name__ == "__main__":
    unittest.main()
