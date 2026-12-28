"""Parse a privately observed trusted A-answer chain; no DNS/network I/O.

The operator must separately verify the actual resolver/query and UTC observation,
then supply original answer text. This parser is not a DNS attestation.
"""
import ipaddress
import re

HOST = "api.openai.com."
DNS_NAME = re.compile(r"(?=.{1,254}\Z)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+\Z")


def provider_record(answer, observed_at):
    if (not isinstance(answer, str) or len(answer) > 8192 or
            type(observed_at) is not int or observed_at <= 0):
        raise ValueError("bounded resolver observation required")
    records = {}
    for line in answer.splitlines():
        if not line.strip():
            continue
        fields = line.split()
        if len(fields) != 5:
            raise ValueError("exact A/CNAME answer lines required")
        name, ttl, cls, kind, value = fields
        name = name.lower()
        if not DNS_NAME.fullmatch(name) or not ttl.isdigit() or cls != "IN" or kind not in ("A", "CNAME"):
            raise ValueError("invalid DNS answer")
        ttl = int(ttl)
        if not 0 < ttl <= 86400:
            raise ValueError("unbounded or zero DNS TTL")
        if kind == "CNAME":
            value = value.lower()
            if not DNS_NAME.fullmatch(value):
                raise ValueError("invalid alias")
        else:
            addr = ipaddress.IPv4Address(value)
            if not addr.is_global or addr.is_reserved or addr.is_multicast or str(addr) != value:
                raise ValueError("only eligible public IPv4")
        if name in records:
            # Never arbitrarily choose between IPs or conflicting aliases.
            raise ValueError("ambiguous answer")
        records[name] = (ttl, kind, value)
    current = HOST
    seen = set()
    ttl_min = 86400
    while current in records and current not in seen and len(seen) < 12:
        ttl, kind, value = records[current]
        ttl_min = min(ttl_min, ttl)
        seen.add(current)
        if kind == "A":
            if seen != set(records):
                raise ValueError("unrelated DNS answer")
            return value, observed_at, observed_at + ttl_min
        current = value
    raise ValueError("incomplete or cyclic provider answer")
