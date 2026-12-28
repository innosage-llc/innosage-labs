"""Trusted Docker app-netns nft authority. No host namespace entry or API access."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import tempfile
import time

from backend import docker_native_deployment as planlib
from backend import hosted_deployment as native

CAP_NET_ADMIN = 1 << 12
TABLE = ("inet", "photo_hosted")
NFT = "/usr/sbin/nft"
# Alpine also installs /sbin/nft via usr merge on some releases; the pinned
# build explicitly verifies the selected binary's path.
RULE = re.compile(r"ip (saddr|daddr) ([\d.]+|@provider4) tcp (sport|dport) (\d+|\d+-\d+) ct state (\{ new, established \}|established) accept\Z")


def read_file(path, limit=2 * 1024 * 1024):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > limit or info.st_mode & 0o022:
            raise ValueError("unsafe policy control file")
        data = stream.read(limit + 1)
        if len(data) > limit:
            raise ValueError("oversized policy control file")
        return data


def namespace():
    status = dict(line.rstrip().split(":", 1) for line in Path("/proc/self/status").read_text().splitlines()
                  if ":" in line)
    if (os.getuid() != 0 or os.geteuid() != 0
            or any(int(status[k], 16) != CAP_NET_ADMIN for k in ("CapEff", "CapPrm", "CapBnd"))
            or status["NoNewPrivs"].strip() != "1" or status["Seccomp"].strip() != "2"):
        raise ValueError("controller requires only NET_ADMIN, NNP and seccomp")
    return os.stat("/proc/self/ns/net").st_ino


def nft(args, policy=None, timeout=2):
    # Fixed invocation only. The controller exposes no arbitrary command API.
    result = subprocess.run([NFT, *args], input=None if policy is None else policy.encode(),
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                            check=False, timeout=timeout)
    if result.returncode or len(result.stdout) > 1024 * 1024:
        raise ValueError("nft operation failed")
    return result.stdout


def get_table():
    return json.loads(nft(["-j", "list", "table", *TABLE]))


def has_table():
    raw = json.loads(nft(["-j", "list", "tables"]))
    return any(x.get("table", {}).get("family") == TABLE[0] and x["table"].get("name") == TABLE[1]
               for x in raw["nftables"])


def policy_shape(policy):
    """Parse only the canonical native generator's deliberately tiny language."""
    chains = {}
    current = None
    provider = False
    for line in (line.strip() for line in policy.splitlines() if line.strip()):
        if line in ("table inet photo_hosted {", "}"):
            continue
        if line == "set provider4 { type ipv4_addr; flags timeout; }":
            provider = True
            continue
        match = re.fullmatch(r"chain (input|output|forward) \{ type filter hook \1 priority -100; policy drop;(?: \})?", line)
        if match:
            current = match[1]
            if current in chains:
                raise ValueError("duplicate canonical chain")
            chains[current] = []
            continue
        if current is None:
            raise ValueError("invalid canonical policy")
        if line == "ct state invalid drop":
            chains[current].append(("invalid",))
            continue
        match = RULE.fullmatch(line)
        if not match:
            raise ValueError("unknown canonical rule")
        ipfield, address, portfield, port, state = match.groups()
        port = tuple(int(x) for x in port.split("-")) if "-" in port else int(port)
        states = ("established", "new") if state.startswith("{") else ("established",)
        chains[current].append((ipfield, address, portfield, port, states))
    if set(chains) != {"input", "output", "forward"} or chains["forward"]:
        raise ValueError("incomplete canonical policy")
    return provider, chains


def clean(obj, fields):
    if not isinstance(obj, dict) or set(obj) - set(fields) - {"handle"}:
        raise ValueError("unknown nft readback field")
    return {k: v for k, v in obj.items() if k != "handle"}


def match(expr, left):
    item = expr.get("match")
    if set(expr) != {"match"} or not isinstance(item, dict) or set(item) != {"op", "left", "right"} or item["left"] != left:
        raise ValueError("unexpected nft match")
    val = item["right"]
    op = item["op"]
    is_state = left == {"ct": {"key": "state"}}
    if (is_state and op != ("==" if isinstance(val, dict) else "in")) or (not is_state and op != "=="):
        raise ValueError("unexpected nft match operation")
    return val


def read_rule(expr):
    if expr == [{"match": {"op": "in", "left": {"ct": {"key": "state"}}, "right": "invalid"}}, {"drop": None}]:
        return ("invalid",)
    if not isinstance(expr, list) or len(expr) != 4 or expr[-1] != {"accept": None}:
        raise ValueError("unexpected nft rule")
    ipfield = next((f for f in ("saddr", "daddr")
                    if expr[0].get("match", {}).get("left") == {"payload": {"protocol": "ip", "field": f}}), None)
    portfield = next((f for f in ("sport", "dport")
                      if expr[1].get("match", {}).get("left") == {"payload": {"protocol": "tcp", "field": f}}), None)
    if not ipfield or not portfield:
        raise ValueError("unexpected nft address or port")
    address = match(expr[0], {"payload": {"protocol": "ip", "field": ipfield}})
    port = match(expr[1], {"payload": {"protocol": "tcp", "field": portfield}})
    if isinstance(port, dict) and set(port) == {"range"}:
        port = tuple(port["range"])
    state = match(expr[2], {"ct": {"key": "state"}})
    if isinstance(state, dict) and set(state) == {"set"}:
        states = tuple(sorted(state["set"]))
    else:
        states = (state,)
    return (ipfield, address, portfield, port, states)


def verify_readback(raw, policy):
    provider, expected = policy_shape(policy)
    actual = {}
    table_seen = False
    set_seen = False
    elems = []
    if not isinstance(raw, dict) or set(raw) != {"nftables"} or not isinstance(raw["nftables"], list):
        raise ValueError("invalid nft JSON")
    for entry in raw["nftables"]:
        if not isinstance(entry, dict) or len(entry) != 1:
            raise ValueError("unexpected nft object")
        kind, value = next(iter(entry.items()))
        if kind == "metainfo":
            continue
        if kind == "table":
            if table_seen or clean(value, ("family", "name")) != {"family": TABLE[0], "name": TABLE[1]}:
                raise ValueError("wrong nft table")
            table_seen = True
        elif kind == "set":
            info = clean(value, ("family", "table", "name", "type", "flags", "elem"))
            elems = info.pop("elem", [])
            if (set_seen or not provider or info != {"family": TABLE[0], "table": TABLE[1], "name": "provider4",
                                                     "type": "ipv4_addr", "flags": ["timeout"]}):
                raise ValueError("wrong provider set")
            set_seen = True
        elif kind == "chain":
            info = clean(value, ("family", "table", "name", "type", "hook", "prio", "policy"))
            label = info["name"]
            if (label not in expected or label in actual or info != {"family": TABLE[0], "table": TABLE[1], "name": label,
                    "type": "filter", "hook": label, "prio": -100, "policy": "drop"}):
                raise ValueError("wrong nft base chain")
            actual[label] = []
        elif kind == "rule":
            info = clean(value, ("family", "table", "chain", "expr"))
            if (info["family"], info["table"]) != TABLE or info["chain"] not in actual:
                raise ValueError("wrong nft rule chain")
            actual[info["chain"]].append(read_rule(info["expr"]))
        else:
            raise ValueError("unexpected nft object kind")
    if not table_seen or set_seen != provider or actual != expected:
        raise ValueError("nft rules differ from exact policy")
    if not isinstance(elems, list) or len(elems) > 1:
        raise ValueError("wrong provider set cardinality")
    if elems:
        item = elems[0]
        if not isinstance(item, dict) or set(item) != {"elem"}:
            raise ValueError("missing provider element expiry")
        item = item["elem"]
        if (not isinstance(item, dict) or set(item) != {"val", "timeout", "expires"}
                or not isinstance(item["val"], str) or type(item["timeout"]) is not int
                or type(item["expires"]) is not int or item["timeout"] <= 0 or not 0 <= item["expires"] <= item["timeout"]):
            raise ValueError("unbounded provider set")
        return item
    return None


def atomic_file(path, value, mode=0o600):
    if path.parent.is_symlink() or not path.parent.is_dir():
        raise ValueError("invalid control output directory")
    fd, name = tempfile.mkstemp(prefix=".policy-", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as stream:
            os.fchmod(stream.fileno(), mode)
            stream.write(planlib.encoded(value))
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(name, path)
    finally:
        try:
            os.unlink(name)
        except FileNotFoundError:
            pass


def checked_table(policy):
    raw = get_table()
    return raw, verify_readback(raw, policy)


def apply_policy(policy):
    if not has_table():
        nft(["-c", "-f", "-"], policy)
        nft(["-f", "-"], policy)
    raw, element = checked_table(policy)
    if element is not None:
        # Re-prepare/restart never inherits a live provider lease.
        clear_provider(policy)
        raw, element = checked_table(policy)
    if element is not None:
        raise ValueError("provider set must start empty")
    return raw


def clear_provider(policy):
    # Never mutate an unknown table, namespace or extra rule.
    checked_table(policy)
    nft(["-f", "-"], "flush set inet photo_hosted provider4\n")
    if checked_table(policy)[1] is not None:
        raise ValueError("could not close provider set")


def publish_target(path, target, relay_gid):
    info = path.parent.lstat()
    if (not stat.S_ISDIR(info.st_mode) or info.st_uid != 0 or info.st_gid != relay_gid
            or stat.S_IMODE(info.st_mode) != 0o2750 or path.name != "target.json"):
        raise ValueError("provider target requires private controller-owned, setgid relay directory")
    atomic_file(path, target, 0o640)
    file = path.lstat()
    if not stat.S_ISREG(file.st_mode) or file.st_uid != 0 or file.st_gid != relay_gid or stat.S_IMODE(file.st_mode) != 0o640:
        raise ValueError("provider target ownership mismatch")


def apply_refresh(plan, prepared, value, label, ns, target_directory, now=time.time):
    policy = plan["namespacePolicies"][label]
    try:
        refresh = planlib.validate_refresh(plan, prepared, value, label, ns, now())
        checked_table(policy)
        text = native.refresh_files(refresh)["replace-provider.nft"]
        nft(["-c", "-f", "-"], text)
        if now() >= refresh["applyBefore"]:
            raise ValueError("refresh deadline passed")
        nft(["-f", "-"], text)
        raw, element = checked_table(policy)
        if (now() >= refresh["applyBefore"] or not element or element["val"] != refresh["target"]["ipv4"]
                or element["timeout"] != refresh["timeoutSeconds"] or element["expires"] <= 0
                or int(now()) + element["expires"] > refresh["target"]["expires"]):
            raise ValueError("provider set readback differs or exceeded deadline")
        relay_gid = int(plan["baseline"]["compose"]["services"][label]["user"].split(":")[1])
        publish_target(target_directory / "target.json", refresh["target"], relay_gid)
        return raw
    except Exception:
        clear_provider(policy)
        raise


def run(label):
    plan = json.loads(read_file(Path("/run/policy-plan/plan.json")))
    planlib.validate(plan)
    if label not in plan["namespacePolicies"]:
        raise ValueError("unknown policy label")
    ns = namespace()
    deadline = time.monotonic() + 180
    prepare = Path("/run/policy-input/prepare.json")
    while True:
        try:
            obj = json.loads(read_file(prepare, 8192))
            break
        except FileNotFoundError:
            if time.monotonic() >= deadline:
                raise ValueError("prepare request not supplied")
            time.sleep(.1)
    prepared = planlib.validate_prepare(plan, obj, label, ns, time.time())
    policy = plan["namespacePolicies"][label]
    raw = apply_policy(policy)
    output = Path("/run/policy-output")
    atomic_file(output / "prepared.json", {"prepared": prepared, "mode": planlib.MODE,
                                            "table": raw, "observedAt": int(time.time())})
    print("NAMESPACE_POLICY_PREPARED", flush=True)
    if not label.startswith("relay-"):
        return
    last = None
    while True:
        try:
            data = read_file(Path("/run/policy-input/refresh.json"), 8192)
        except FileNotFoundError:
            time.sleep(.1)
            continue
        except Exception:
            clear_provider(policy)
            raise
        marker = hashlib.sha256(data).hexdigest()
        if marker == last:
            time.sleep(.1)
            continue
        last = marker
        try:
            raw = apply_refresh(plan, prepared, json.loads(data), label, ns, Path("/run/provider-target"))
            atomic_file(output / "refresh.json", {"inputSHA256": marker, "mode": planlib.MODE,
                                                    "table": raw, "observedAt": int(time.time())})
            print("PROVIDER_REFRESH_VERIFIED", flush=True)
        except Exception:
            # A malformed JSON fails before apply_refresh(). Close only this
            # verified set and allow a fresh owner-issued record, not fallback.
            clear_provider(policy)
            atomic_file(output / "refresh.json", {"inputSHA256": marker, "mode": planlib.MODE,
                                                    "state": "held", "observedAt": int(time.time())})
            print("PROVIDER_REFRESH_HELD", flush=True)
        time.sleep(.1)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--label", required=True)
    args = parser.parse_args()
    try:
        run(args.label)
    except Exception:
        # Fixed messages avoid publishing any payload or private target.
        print("NAMESPACE_POLICY_BLOCKED", flush=True)
        raise SystemExit(2)


if __name__ == "__main__":
    main()
