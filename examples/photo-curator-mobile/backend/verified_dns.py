"""Bounded trusted A-answer parsing; no DNS/network I/O.

An operator independently verifies the resolver/question and observation UTC.
The parser is not a DNS attestation and never grants an outbound address set.
"""
import ipaddress
import re

HOST = "api.openai.com."
DNS_NAME = re.compile(r"(?=.{1,254}\Z)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+\Z")
MAX_A_RECORDS = 8
MAX_OWNERS = 12
# Conservatively exclude every IANA IPv4 special-purpose block, including
# globally reachable protocol anycast assignments. Older Python releases
# classify some of these as global. No provider needs these dedicated ranges.
# https://www.iana.org/assignments/iana-ipv4-special-registry/
SPECIAL_IPV4 = tuple(ipaddress.IPv4Network(cidr) for cidr in (
    "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8",
    "169.254.0.0/16", "172.16.0.0/12", "192.0.0.0/24", "192.0.2.0/24",
    "192.31.196.0/24", "192.52.193.0/24", "192.88.99.0/24", "192.168.0.0/16",
    "192.175.48.0/24", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24",
    "224.0.0.0/4", "240.0.0.0/4",
))


def public_ipv4(value):
    if not isinstance(value, str):
        raise ValueError("canonical public IPv4 required")
    addr = ipaddress.IPv4Address(value)
    if (not addr.is_global or addr.is_reserved or addr.is_multicast or str(addr) != value
            or any(addr in scope for scope in SPECIAL_IPV4)):
        raise ValueError("only eligible public IPv4")
    return addr


def provider_rrset(answer):
    """Validate the entire connected CNAME/A answer and return sorted A's, minimum TTL."""
    if not isinstance(answer, str) or not answer.isascii() or not 0 < len(answer) <= 8192:
        raise ValueError("bounded resolver observation required")
    records = {}
    seen_records = set()
    ttl_min = 86400
    for line in answer.splitlines():
        if not line.strip():
            continue
        fields = line.split()
        if len(fields) != 5:
            raise ValueError("exact A/CNAME answer lines required")
        name, ttl, cls, kind, value = fields
        name = name.lower()
        if (not DNS_NAME.fullmatch(name) or not re.fullmatch(r"[0-9]{1,5}", ttl)
                or cls != "IN" or kind not in ("A", "CNAME")):
            raise ValueError("invalid DNS answer")
        ttl = int(ttl)
        if not 0 < ttl <= 86400:
            raise ValueError("unbounded or zero DNS TTL")
        ttl_min = min(ttl_min, ttl)
        if kind == "CNAME":
            value = value.lower()
            if not DNS_NAME.fullmatch(value):
                raise ValueError("invalid alias")
        else:
            public_ipv4(value)
        ident = (name, kind, value)
        if ident in seen_records:
            raise ValueError("duplicate DNS record")
        seen_records.add(ident)
        group = records.setdefault(name, [])
        if group and (kind != "A" or group[0][0] != "A"):
            raise ValueError("mixed or ambiguous alias")
        group.append((kind, value))
        if len(group) > MAX_A_RECORDS or len(records) > MAX_OWNERS:
            raise ValueError("unbounded answer set")
    current = HOST
    seen = set()
    while current in records and current not in seen and len(seen) < MAX_OWNERS:
        group = records[current]
        seen.add(current)
        if group[0][0] == "A":
            if seen != set(records):
                raise ValueError("unrelated DNS answer")
            return tuple(sorted((value for _, value in group), key=public_ipv4)), ttl_min
        current = group[0][1]
    raise ValueError("incomplete or cyclic provider answer")


def provider_record(answer, observed_at, preferred=None, cache_age=0):
    """Select one address. The preferred endpoint is only a stability hint, not trust.

    The caller must supply the actual observation's start second and any cache age
    in seconds. It must not re-date an old answer. Selection never bypasses whole
    RRset validation. An operator providing a preferred address verifies that it
    is the still-authorized address in this exact active relay.
    """
    if (type(observed_at) is not int or observed_at <= 0
            or type(cache_age) is not int or not 0 <= cache_age <= 86400):
        raise ValueError("bounded observation time and cache age required")
    addresses, ttl_min = provider_rrset(answer)
    if cache_age >= ttl_min:
        raise ValueError("expired cached DNS answer")
    if preferred is not None:
        public_ipv4(preferred)
    selected = preferred if preferred in addresses else addresses[0]
    return selected, observed_at, observed_at + ttl_min - cache_age
