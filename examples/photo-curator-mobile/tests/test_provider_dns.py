"""Only public-answer-shaped synthetic fixtures; never call a real resolver/provider."""
import copy
from datetime import datetime, timezone
from email.utils import format_datetime
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from backend import docker_native_deployment as native
from backend.test_docker_native_deployment import plan, readback
from scripts import provider_dns as doh


def date(value):
    return format_datetime(datetime.fromtimestamp(value, timezone.utc), usegmt=True)


def receipt(body=None, start=1000, complete=1001, age=0, ttl=40):
    if body is None:
        body = {"Status": 0, "TC": False, "CD": False, "AD": False,
                "Question": [{"name": "api.openai.com", "type": 1}],
                "Answer": [{"name": "api.openai.com", "type": 1, "TTL": ttl, "data": "8.8.8.8"},
                           {"name": "api.openai.com.", "type": 1, "TTL": ttl-2, "data": "8.8.4.4"}]}
    return {"version": 1, "resolver": "google", "startedAt": start, "completedAt": complete,
            "elapsedMillis": 800, "httpStatus": 200, "tlsVerified": True,
            "httpDate": date(complete-age), "httpAge": age,
            "contentType": "application/json; charset=UTF-8", "body": json.dumps(body)}


def prepared(p, slot="a"):
    return native.prepare_request(p, "relay-"+slot, 101, {"relay-"+slot: "a"*64}, 990)


def previous(p, prep, address="8.8.8.8"):
    old = native.build_refresh(p, prep, "a", address, 989, 1020, 990)
    raw = native.encoded(old)
    obs = {"inputSHA256": hashlib.sha256(raw).hexdigest(), "mode": native.MODE,
           "observedAt": 991,
           "table": readback(p["namespacePolicies"]["relay-a"],
                             {"val": address, "timeout": 28, "expires": 27})}
    return raw, obs


class DNSObservation(unittest.TestCase):
    def test_full_answer_min_ttl_after_cache_age_and_latency(self):
        v = receipt(age=4)
        text, start, expire, effective_age, renew_by = doh.validate_observation(v, 1002)
        self.assertIn("8.8.4.4", text)
        self.assertEqual((start, expire, effective_age), (1000, 1034, 4))
        self.assertEqual(renew_by, 1018)
        # URL itself is fixed; the JSON question is still independently checked.
        self.assertEqual(doh.URLS["google"].split("?")[0], "https://dns.google/resolve")
        self.assertEqual(doh.URLS["cloudflare"].split("?")[0], "https://cloudflare-dns.com/dns-query")

    def test_json_question_status_and_every_record_fail_closed(self):
        base = json.loads(receipt()["body"])
        changes = (
            {"Status": 2}, {"Status": False}, {"TC": True}, {"CD": True},
            {"Question": [{"name": "other.example.", "type": 1}]},
            {"Question": [{"name": "api.openai.com.", "type": 28}]},
            {"Answer": []},
            {"Answer": base["Answer"]+[base["Answer"][0]]},
            {"Answer": base["Answer"] + [{"name": "extra.example", "type": 1, "TTL": 30, "data": "1.1.1.1"}]},
            {"Answer": base["Answer"] + [{"name": "api.openai.com", "type": 1, "TTL": 30, "data": "198.18.0.1"}]},
            {"Answer": base["Answer"] + [{"name": "api.openai.com", "type": 5, "TTL": 30, "data": "cdn.example."}]},
            {"Answer": [{"name": "api.openai.com", "type": 1, "TTL": True, "data": "1.1.1.1"}]},
            {"Answer": [{"name": "api.openai.com", "type": 1, "TTL": 40, "data": "1.1.1.1\nfoo"}]},
        )
        for change in changes:
            with self.subTest(change=change):
                with self.assertRaises(ValueError):
                    doh.validate_observation(receipt({**base, **change}), 1002)
        bad = receipt()
        bad["body"] = bad["body"].replace('"Status": 0', '"Status": 2, "Status": 0')
        with self.assertRaises(ValueError):
            doh.validate_observation(bad, 1002)

    def test_cache_replay_clock_and_short_margin(self):
        for changes in ({"completedAt": 1003}, {"startedAt": 1002},
                        {"httpDate": date(1020)}, {"httpDate": date(965)},
                        {"httpAge": 36}, {"elapsedMillis": 6500}, {"tlsVerified": False},
                        {"resolver": "not-approved"}, {"httpStatus": 302}):
            with self.subTest(changes=changes):
                with self.assertRaises(ValueError):
                    doh.validate_observation({**receipt(), **changes}, 1002)
        for now in (999, 1027, 1040):
            with self.assertRaises(ValueError):
                doh.validate_observation(receipt(), now)
        with self.assertRaises(ValueError):
            doh.validate_observation(receipt(ttl=12), 1002)
        # A conservative wall-clock/date age cannot grant extra time.
        v = receipt(age=0)
        v["httpDate"] = date(997)
        self.assertEqual(doh.validate_observation(v, 1002)[2], 1034)

    def test_headers_no_redirect_duplicate_or_extra_blocks(self):
        ok = f"HTTP/1.1 200 OK\r\nDate: {date(1001)}\r\nContent-Type: application/dns-json\r\n\r\n".encode()
        self.assertEqual(doh.response_headers(ok), (date(1001), 0, "application/dns-json"))
        for data in (ok.replace(b"200", b"302", 1), ok.replace(b"Date:", b"X-Date:"),
                     ok + ok, ok.replace(b"Date:", b"Age: 1\r\nAge: 2\r\nDate:"),
                     ok.replace(b"application/dns-json", b"text/html"),
                     ok.replace(b"Date:", b" Age: 1\r\nDate:")):
            with self.assertRaises(ValueError):
                doh.response_headers(data)

    def test_observe_uses_only_fixed_tls_curl_and_an_empty_sensitive_environment(self):
        v = receipt()
        def runner(argv, **kwargs):
            self.assertEqual(argv[:2], ["/usr/bin/curl", "-q"])
            self.assertEqual(argv[-1], doh.URLS["google"])
            self.assertNotIn("--insecure", argv)
            self.assertNotIn("-L", argv)
            self.assertEqual(argv[argv.index("--noproxy")+1], "*")
            self.assertNotIn("OPENAI_API_KEY", kwargs["env"])
            self.assertEqual(kwargs["timeout"], 7)
            Path(argv[argv.index("--output")+1]).write_text(v["body"])
            Path(argv[argv.index("--dump-header")+1]).write_bytes(
                f"HTTP/1.1 200 OK\r\nDate: {v['httpDate']}\r\nContent-Type: {v['contentType']}\r\n\r\n".encode())
            return subprocess.CompletedProcess(argv, 0, b"0 200", b"")
        with tempfile.TemporaryDirectory() as root:
            ca = Path(root)/"synthetic-ca"; ca.touch()
            with patch.object(doh.subprocess, "run", side_effect=runner), \
                    patch.object(doh.time, "time", side_effect=[1000.2, 1001.0]), \
                    patch.object(doh.time, "monotonic", side_effect=[10.0, 10.8]), \
                    patch.dict(os.environ, {"OPENAI_API_KEY": "fixture-only"}):
                result = doh.observe("google", ca)
                self.assertTrue(result["tlsVerified"])
            with patch.object(doh.subprocess, "run", return_value=subprocess.CompletedProcess([], 60, b"60 000", b"")), \
                    patch.object(doh.time, "time", side_effect=[1000.2, 1001.0]), \
                    patch.object(doh.time, "monotonic", side_effect=[10.0, 10.8]):
                with self.assertRaises(ValueError):
                    doh.observe("google", ca)
            with patch.object(doh.subprocess, "run", side_effect=runner), \
                    patch.object(doh.time, "time", side_effect=[1000.2, 1020.0]), \
                    patch.object(doh.time, "monotonic", side_effect=[10.0, 10.8]):
                with self.assertRaises(ValueError):
                    doh.observe("google", ca)


class FreshRefresh(unittest.TestCase):
    def test_exact_single_target_selection_retention_expiration(self):
        p = plan()
        prep = prepared(p)
        value, renew = doh.build_observed_refresh(p, prep, "a", receipt(), 1002)
        self.assertEqual(value["refresh"]["target"]["ipv4"], "8.8.4.4")
        self.assertEqual(value["refresh"]["applyBefore"], 1004)
        self.assertEqual(value["refresh"]["timeoutSeconds"], 34)
        self.assertEqual(renew, 1020)
        old, confirmed = previous(p, prep)
        retained, _ = doh.build_observed_refresh(p, prep, "a", receipt(), 1002, old, confirmed)
        self.assertEqual(retained["refresh"]["target"]["ipv4"], "8.8.8.8")
        v = receipt(start=1020, complete=1021)
        expired, _ = doh.build_observed_refresh(p, prep, "a", v, 1022, old, confirmed)
        self.assertEqual(expired["refresh"]["target"]["ipv4"], "8.8.4.4")
        changed = json.loads(receipt()["body"])
        changed["Answer"] = changed["Answer"][1:]
        replacement, _ = doh.build_observed_refresh(p, prep, "a", receipt(changed), 1002, old, confirmed)
        self.assertEqual(replacement["refresh"]["target"]["ipv4"], "8.8.4.4")

    def test_binding_and_prior_receipt_integrity(self):
        p = plan(); prep = prepared(p); raw, confirmation = previous(p, prep)
        for change in ({"inputSHA256": "a"*64}, {"mode": "unknown"},
                       {"observedAt": 1021}, {"table": readback(p["namespacePolicies"]["relay-a"])},
                       {"table": readback(p["namespacePolicies"]["relay-a"],
                                          {"val": "8.8.4.4", "timeout": 28, "expires": 27})}):
            with self.subTest(change=change):
                with self.assertRaises(ValueError):
                    doh.build_observed_refresh(p, prep, "a", receipt(), 1002, raw, {**confirmation, **change})
        for prior, confirm in ((raw, None), (None, confirmation)):
            with self.assertRaises(ValueError):
                doh.build_observed_refresh(p, prep, "a", receipt(), 1002, prior, confirm)
        for slot in ("b", "c"):
            with self.assertRaises(ValueError):
                doh.build_observed_refresh(p, prep, slot, receipt(), 1002, raw, confirmation)
        changed = copy.deepcopy(prep); changed["namespace"] += 1
        with self.assertRaises(ValueError):
            doh.build_observed_refresh(p, changed, "a", receipt(), 1002, raw, confirmation)

    def test_private_files_no_override_or_read_symlink(self):
        with tempfile.TemporaryDirectory() as folder:
            p = Path(folder)/"receipt"
            doh.write_private(p, b"fixture")
            self.assertEqual(p.stat().st_mode & 0o777, 0o600)
            self.assertEqual(doh.private_bytes(p, 100), b"fixture")
            with self.assertRaises(FileExistsError):
                doh.write_private(p, b"replacement")
            link = p.with_name("symlink"); link.symlink_to(p)
            with self.assertRaises(OSError):
                doh.private_bytes(link, 100)
            p.chmod(0o644)
            with self.assertRaises(ValueError):
                doh.private_bytes(p, 100)
