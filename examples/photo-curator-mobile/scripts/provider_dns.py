"""Host operator: observe the fixed provider DNS name or prepare one bounded renewal.

No scheduler, provider connection, Docker write, namespace mutation or secrets.
The operator must approve the resolver, trust bundle, active prepare and (when
available) independently read back the current controller receipt. A local
observation file is evidence under that operator's custody, not a signed
network attestation. Never copy it into an app container or accept client input.
"""
import argparse
from datetime import timezone
from email.utils import format_datetime, parsedate_to_datetime
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import tempfile
import time

from backend import docker_native_deployment as native, netpolicy_controller as controller
from backend.verified_dns import DNS_NAME, HOST, provider_record, provider_rrset

URLS = {
    "google": "https://dns.google/resolve?name=api.openai.com&type=A&edns_client_subnet=0.0.0.0%2F0",
    "cloudflare": "https://cloudflare-dns.com/dns-query?name=api.openai.com&type=A",
}
QUERY_SECONDS = 6
# Six seconds for a bounded next observation, two for the existing controller
# apply window, and three seconds conservatively reserved for operator overhead.
RENEW_MARGIN = QUERY_SECONDS + 2 + 3
FIELDS = {"version", "resolver", "startedAt", "completedAt", "elapsedMillis",
          "httpStatus", "tlsVerified", "httpDate", "httpAge", "contentType", "body"}


def unique_object(pairs):
    obj = {}
    for key, value in pairs:
        if key in obj:
            raise ValueError("duplicate JSON field")
        obj[key] = value
    return obj


def reject_nonfinite(_):
    raise ValueError("nonfinite JSON")


def strict_json(data):
    return json.loads(data, object_pairs_hook=unique_object, parse_constant=reject_nonfinite)


def dns_name(value):
    if not isinstance(value, str) or not value.isascii():
        raise ValueError("invalid DNS name")
    name = value.lower() if value.endswith(".") else value.lower() + "."
    if not DNS_NAME.fullmatch(name):
        raise ValueError("invalid DNS name")
    return name


def answer_text(body):
    if not isinstance(body, str) or not 0 < len(body.encode("utf-8")) <= 8192:
        raise ValueError("bounded DNS body required")
    data = strict_json(body)
    if (not isinstance(data, dict) or type(data.get("Status")) is not int
            or data["Status"] != 0 or data.get("TC") is not False or data.get("CD") is not False
            or not isinstance(data.get("Question"), list) or len(data["Question"]) != 1
            or not isinstance(data.get("Answer"), list) or not 1 <= len(data["Answer"]) <= 19):
        raise ValueError("complete successful DNS response required")
    question = data["Question"][0]
    if (not isinstance(question, dict) or set(question) != {"name", "type"}
            or type(question["type"]) is not int or question["type"] != 1
            or dns_name(question["name"]) != HOST):
        raise ValueError("unexpected DNS question")
    rows = []
    for record in data["Answer"]:
        if (not isinstance(record, dict) or set(record) != {"name", "type", "TTL", "data"}
                or type(record["type"]) is not int or record["type"] not in (1, 5)
                or type(record["TTL"]) is not int or not 0 < record["TTL"] <= 86400
                or not isinstance(record["data"], str) or not record["data"].isascii()
                or any(c.isspace() for c in record["data"])):
            raise ValueError("invalid DNS answer record")
        value = dns_name(record["data"]) if record["type"] == 5 else record["data"]
        rows.append(f'{dns_name(record["name"])} {record["TTL"]} IN '
                    f'{"A" if record["type"] == 1 else "CNAME"} {value}')
    text = "\n".join(rows)
    provider_rrset(text)
    return text


def content_type(value):
    if not isinstance(value, str) or not re.fullmatch(
            r"application/(?:dns-json|json)(?:;\s*charset=utf-8)?", value, re.I):
        raise ValueError("unexpected DNS MIME type")
    return value


def response_headers(data):
    """One HTTP response, no redirects/interim blocks, no duplicate age/date/type."""
    if not isinstance(data, bytes) or not 0 < len(data) <= 32768:
        raise ValueError("bounded HTTPS headers required")
    text = data.decode("iso8859-1").replace("\r\n", "\n")
    lines = text.split("\n")
    if not lines or not re.fullmatch(r"HTTP/1\.[01] 200(?: .*)?", lines[0]):
        raise ValueError("unexpected HTTPS response status")
    values = {}
    ended = False
    for line in lines[1:]:
        if not line:
            ended = True
            continue
        if ended or line.startswith((" ", "\t")) or ":" not in line:
            raise ValueError("ambiguous HTTPS headers")
        key, value = line.split(":", 1)
        key = key.lower()
        if not re.fullmatch(r"[a-z0-9!#$%&'*+.^_`|~-]+", key):
            raise ValueError("invalid HTTPS header")
        if key in ("date", "age", "content-type"):
            if key in values:
                raise ValueError("duplicated freshness or MIME header")
            values[key] = value.strip()
    if not ended or not {"date", "content-type"} <= values.keys():
        raise ValueError("missing HTTPS date or MIME type")
    age = values.get("age", "0")
    if not re.fullmatch(r"[0-9]{1,5}", age):
        raise ValueError("invalid HTTPS Age")
    return values["date"], int(age), content_type(values["content-type"])


def validate_observation(value, now):
    if (not isinstance(value, dict) or set(value) != FIELDS
            or type(value["version"]) is not int or value["version"] != 1
            or value["resolver"] not in URLS or value["tlsVerified"] is not True
            or type(value["httpStatus"]) is not int or value["httpStatus"] != 200
            or any(type(value[k]) is not int for k in (
                "startedAt", "completedAt", "elapsedMillis", "httpAge"))
            or type(now) is not int or not 0 < value["startedAt"] <= value["completedAt"] <= now
            or not 0 <= value["elapsedMillis"] <= QUERY_SECONDS * 1000
            or abs((value["completedAt"] - value["startedAt"]) * 1000 -
                   value["elapsedMillis"]) > 1500
            or not 0 <= value["httpAge"] <= 86400):
        raise ValueError("bounded verified HTTPS observation required")
    content_type(value["contentType"])
    date = parsedate_to_datetime(value["httpDate"])
    if (date.tzinfo is None or date.utcoffset() != timezone.utc.utcoffset(None)
            or format_datetime(date, usegmt=True) != value["httpDate"]):
        raise ValueError("invalid HTTPS Date")
    date = int(date.timestamp())
    apparent = value["completedAt"] - date
    # Allow only small rounding/clock skew, and no unexplained old cached date.
    if apparent < -2 or abs(max(0, apparent) - value["httpAge"]) > QUERY_SECONDS + 2:
        raise ValueError("stale or inconsistent HTTPS cache timestamps")
    age = max(value["httpAge"], apparent, 0)
    text = answer_text(value["body"])
    _, verified_at, expires = provider_record(text, value["startedAt"], cache_age=age)
    _, renew_by = renewal_window(verified_at, expires, now)
    return text, verified_at, expires, age, renew_by


def renewal_window(verified_at, expires, now):
    """Return remaining lifetime and latest planned re-observation time (not a timer)."""
    if any(type(t) is not int for t in (verified_at, expires, now)) or not 0 < verified_at <= now < expires:
        raise ValueError("invalid or expired renewal window")
    remaining = expires - now
    if remaining <= RENEW_MARGIN:
        raise ValueError("insufficient TTL for bounded renewal")
    return remaining, min(now + remaining // 2, expires - RENEW_MARGIN)


def observe(resolver, ca_bundle):
    if resolver not in URLS or not ca_bundle.is_absolute() or not ca_bundle.is_file():
        raise ValueError("approved official resolver and local trust bundle required")
    # Fixed curl binary and HTTPS endpoints; no proxy, user curlrc, redirects,
    # arbitrary query, secret inheritance or resolver access inside app containers.
    with tempfile.TemporaryDirectory(prefix="photo-doh-") as folder:
        body, headers = Path(folder) / "body", Path(folder) / "headers"
        cmd = ["/usr/bin/curl", "-q", "--proto", "=https", "--tlsv1.2", "--http1.1",
               "--noproxy", "*", "--cacert", str(ca_bundle), "--connect-timeout", "3",
               "--max-time", str(QUERY_SECONDS), "--max-redirs", "0", "--max-filesize", "8192",
               "--fail", "--silent", "--show-error", "--header", "accept: application/dns-json",
               "--header", "cache-control: no-cache", "--dump-header", str(headers),
               "--output", str(body), "--write-out", "%{ssl_verify_result} %{http_code}", URLS[resolver]]
        begin_utc, begin_mono = time.time(), time.monotonic()
        result = subprocess.run(cmd, env={"PATH": "/usr/bin:/bin", "LC_ALL": "C"},
                                capture_output=True, timeout=QUERY_SECONDS + 1, check=False)
        end_utc, elapsed = time.time(), time.monotonic() - begin_mono
        if (result.returncode or result.stdout != b"0 200" or not 0 <= elapsed <= QUERY_SECONDS
                or abs((end_utc - begin_utc) - elapsed) > 1):
            raise ValueError("HTTPS resolver transport or clock verification failed")
        if body.stat().st_size > 8192 or headers.stat().st_size > 32768:
            raise ValueError("oversized resolver response")
        date, age, mime = response_headers(headers.read_bytes())
        value = {"version": 1, "resolver": resolver, "startedAt": int(begin_utc),
                 "completedAt": int(end_utc), "elapsedMillis": int(elapsed*1000),
                 "httpStatus": 200, "tlsVerified": True, "httpDate": date,
                 "httpAge": age, "contentType": mime, "body": body.read_bytes().decode("utf-8")}
        validate_observation(value, int(end_utc))
        return value


def prior_preference(plan, prepare, slot, old_input, receipt, now):
    """Use only the latest independently observed accepted controller readback."""
    if (not isinstance(receipt, dict)
            or set(receipt) != {"inputSHA256", "mode", "table", "observedAt"}
            or receipt["inputSHA256"] != hashlib.sha256(old_input).hexdigest()
            or receipt["mode"] != native.MODE or type(receipt["observedAt"]) is not int
            or not 0 < receipt["observedAt"] <= now):
        raise ValueError("unbound prior controller receipt")
    label = "relay-" + slot
    prior = native.validate_refresh(plan, prepare, strict_json(old_input), label,
                                    prepare["namespace"], receipt["observedAt"])
    element = controller.verify_readback(receipt["table"], plan["namespacePolicies"][label])
    target = prior["target"]
    if (not element or element["val"] != target["ipv4"]
            or element["timeout"] != prior["timeoutSeconds"]
            or receipt["observedAt"] + element["expires"] > target["expires"]):
        raise ValueError("prior controller readback mismatch")
    if now >= min(target["expires"], receipt["observedAt"] + element["expires"]):
        return None
    return element["val"]


def build_observed_refresh(plan, prepare, slot, value, now, old_input=None, prior_receipt=None):
    if (old_input is None) != (prior_receipt is None):
        raise ValueError("prior input and receipt must be paired")
    text, verified_at, expires, age, renew_by = validate_observation(value, now)
    preferred = None if old_input is None else prior_preference(plan, prepare, slot, old_input, prior_receipt, now)
    ip, started, expiry = provider_record(text, verified_at, preferred=preferred, cache_age=age)
    assert (started, expiry) == (verified_at, expires)
    refresh = native.build_refresh(plan, prepare, slot, ip, started, expiry, now)
    return refresh, renew_by


def private_bytes(path, limit):
    # Operator artifacts only. Avoid symlink and nonregular-file reads.
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as stream:
        st = os.fstat(stream.fileno())
        if (not stat.S_ISREG(st.st_mode) or st.st_uid != os.geteuid()
                or st.st_mode & 0o077 or st.st_size > limit):
            raise ValueError("bounded owner-private operator file required")
        data = stream.read(limit+1)
    if not 0 < len(data) <= limit:
        raise ValueError("bounded owner-private operator file required")
    return data


def write_private(path, data):
    parent = path.parent.lstat()
    if not stat.S_ISDIR(parent.st_mode) or parent.st_uid != os.geteuid() or parent.st_mode & 0o077:
        raise ValueError("owner-private output directory required")
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "wb") as stream:
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())


def main():
    p = argparse.ArgumentParser(description=__doc__)
    sub = p.add_subparsers(dest="action", required=True)
    o = sub.add_parser("observe")
    o.add_argument("--resolver", choices=sorted(URLS), default="google")
    o.add_argument("--ca-bundle", type=Path, required=True)
    o.add_argument("--out", type=Path, required=True)
    b = sub.add_parser("build")
    b.add_argument("bundle", type=Path)
    b.add_argument("--prepared", type=Path, required=True)
    b.add_argument("--slot", choices=("a", "b", "c"), required=True)
    b.add_argument("--observation", type=Path, required=True)
    b.add_argument("--previous-refresh", type=Path)
    b.add_argument("--previous-receipt", type=Path)
    b.add_argument("--out", type=Path, required=True)
    args = p.parse_args()
    if args.action == "observe":
        value = observe(args.resolver, args.ca_bundle)
        write_private(args.out, native.encoded(value))
        print("DNS_OBSERVED (not applied)")
    else:
        plan = native.read_bundle(args.bundle)
        prepare = strict_json(private_bytes(args.prepared, 8192))
        obs = strict_json(private_bytes(args.observation, 65536))
        prior = private_bytes(args.previous_refresh, 8192) if args.previous_refresh else None
        receipt = strict_json(private_bytes(args.previous_receipt, 65536)) if args.previous_receipt else None
        value, renew = build_observed_refresh(plan, prepare, args.slot, obs, int(time.time()), prior, receipt)
        write_private(args.out, native.encoded(value))
        print(json.dumps({"state": "prepared-not-applied", "renewBy": renew,
                          "applyBefore": value["refresh"]["applyBefore"],
                          "expires": value["refresh"]["target"]["expires"]}))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, TypeError, KeyError, OverflowError, subprocess.TimeoutExpired):
        raise SystemExit("DNS_OBSERVATION_OR_REFRESH_HELD")
