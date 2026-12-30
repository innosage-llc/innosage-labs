"""Offline deterministic hosted-beta Compose + namespace nft plan generator."""
import argparse
import hashlib
import ipaddress
import json
from pathlib import Path
import re
import time

from backend.hosted_deploy_runtime import target_record


SLOTS = "abc"
LOCAL_IMAGE = re.compile(r"sha256:[a-f0-9]{64}\Z")
REPO_IMAGE = re.compile(r"(?:[a-z0-9.-]+(?::[0-9]+)?/)?"
                        r"(?:[a-z0-9]+(?:[._-][a-z0-9]+)*/)*"
                        r"[a-z0-9]+(?:[._-][a-z0-9]+)*@sha256:[a-f0-9]{64}\Z")
PIN = re.compile(r"[a-f0-9]{64}\Z")
AUTHORITY = "photo-curator-staging.innosage.co:8443"
LOOPBACK_PORT = {"synthetic": 18746, "testers": 18744}


def required_route(cohort):
    """Expected split-host inventory. This declaration never installs a route."""
    return {"authority": AUTHORITY, "forwardedHost": AUTHORITY, "cohort": cohort,
            "vpsUpstreams": [{"peer": "Mac Studio", "privateTCP": 18745}],
            "upstream": f"127.0.0.1:{LOOPBACK_PORT[cohort]}",
            "exclusive": True, "fallbacks": [], "redirects": []}


def rules(inbound, outbound, *, provider=False):
    # Exact TCP tuples in both directions, including response packets. No
    # blanket established/related exception, no IPv6, UDP, DNS or forwarding.
    def chain(name, direction, requests, responses):
        lines = [f"  chain {name} {{ type filter hook {name} priority -100; policy drop;",
                 "    ct state invalid drop"]
        for address, port in requests:
            lines.append(f"    ip {direction} {address} tcp dport {port} ct state {{ new, established }} accept")
        for address, port in responses:
            lines.append(f"    ip {direction} {address} tcp sport {port} ct state established accept")
        return "\n".join(lines + ["  }"])
    return "\n".join(["table inet photo_hosted {",
                         *(["  set provider4 { type ipv4_addr; flags timeout; }"] if provider else []),
                         chain("input", "saddr", inbound, outbound),
                         chain("output", "daddr", outbound, inbound),
                         "  chain forward { type filter hook forward priority -100; policy drop; }",
                         "}", ""])


def build_plan(environment, image, authority, provider_ip, pins, verified_at, expires):
    if environment not in ("synthetic", "testers"):
        raise ValueError("exact environment required")
    # Explicit image digest, one reviewed authority and distinct roots per cohort.
    if not isinstance(image, str) or not (LOCAL_IMAGE.fullmatch(image) or REPO_IMAGE.fullmatch(image)):
        raise ValueError("immutable preloaded local image ID or repository digest required")
    if authority != AUTHORITY:
        raise ValueError("exact reviewed staging authority required")
    ip = target_record(environment, "a", provider_ip, verified_at, expires)["ipv4"]
    if not isinstance(pins, dict) or set(pins) != set(SLOTS) or any(not isinstance(p, str) or not PIN.fullmatch(p) for p in pins.values()) or len(set(pins.values())) != 3:
        raise ValueError("three distinct public leaf SHA256 pins required")
    base = 28 if environment == "synthetic" else 30
    profile = "synthetic-v2" if environment == "synthetic" else "testers"
    root = f"/srv/photo-curator/{profile}"
    prefix = f"photo-curator-{profile}"
    plan = {"environment": environment, "profile": profile, "authority": authority, "providerIPv4": str(ip),
            "providerVerifiedAt": verified_at, "providerExpires": expires,
            "compose": {"name": prefix, "services": {}, "networks": {}},
            "configs": {}, "nft": {}, "targets": {}, "hostIngressPort": LOOPBACK_PORT[environment]}
    plan["ingressRoute"] = required_route(environment)
    plan["imagePolicy"] = {
        "reference": image, "pullPolicy": "never",
        "identityType": "local-config-id" if LOCAL_IMAGE.fullmatch(image) else "repository-digest",
        "requirePreloadedConfigIDRootFSSourceReadback": True,
    }
    services, networks = plan["compose"]["services"], plan["compose"]["networks"]

    def addr(net, last):
        return f"172.{base}.{net}.{last}"
    def network(name, n, internal):
        networks[name] = {"driver": "bridge", "internal": internal, "enable_ipv6": False,
                          "ipam": {"config": [{"subnet": addr(n, 0) + "/24", "gateway": addr(n, 1)}]}}
    def mount(path, target, read_only=True):
        return {"type": "bind", "source": root + "/" + path, "target": target,
                "read_only": read_only, "bind": {"create_host_path": False}}
    def service(name, uid, command, links, mounts, *, netns=None, ports=None, relay=False):
        s = {"image": image, "pull_policy": "never", "user": f"{uid}:{uid}", "read_only": True, "init": True,
             "privileged": False, "cap_drop": ["ALL"], "security_opt": ["no-new-privileges:true"],
             "restart": "no", "pids_limit": 128, "mem_limit": "768m", "cpus": 1.0,
             "tmpfs": ["/tmp:rw,noexec,nosuid,nodev,size=256m,mode=1777"],
             "environment": {"PYTHONDONTWRITEBYTECODE": "1", "PYTHONUNBUFFERED": "1"},
             "logging": {"driver": "local", "options": {"max-size": "1m", "max-file": "2"}},
             "command": ["python", "-B", "-m", "backend.hosted_deploy_runtime", "guard",
                         "--marker", "/run/start-gate/allow.json", "--label", name, "--", *command],
             "volumes": [mount(f"gates/{name}", "/run/start-gate"), *mounts]}
        if netns:
            s["network_mode"] = "service:" + netns
        else:
            s["networks"] = {n: {"ipv4_address": a} for n, a in links.items()}
            s["sysctls"] = {"net.ipv4.ip_unprivileged_port_start": "443" if relay else "1024",
                            "net.ipv6.conf.all.disable_ipv6": "1"}
        if ports:
            s["ports"] = ports
        services[name] = s

    network("ingress", 1, True)
    gateway_links = {"ingress": addr(1, 2)}
    gw_worker_allow = []
    gateway_config = {"state": "/state", "authority": authority, "port": 8743, "workers": {}}
    gateway_mounts = [mount("gateway/config.json", "/run/config.json"), mount("gateway/state", "/state", False)]
    if environment == "testers":
        gateway_config["projectFile"] = "/run/secrets/project"
        gateway_mounts.append(mount("gateway/project", gateway_config["projectFile"]))
    for idx, slot in enumerate(SLOTS):
        subnet = 10 + idx
        private = "private-" + slot
        uplink = "uplink-" + slot
        funded = environment == "testers" or slot == "a"
        network(private, subnet, True)
        if funded:
            network(uplink, 20 + idx, False)
        worker, relay = "worker-" + slot, "relay-" + slot
        g, w, r = addr(subnet, 2), addr(subnet, 3), addr(subnet, 4)
        gateway_links[private] = g
        gw_worker_allow.append((w, "8743"))
        gateway_mounts += [mount(f"gateway/{slot}/bootstrap", f"/run/secrets/{slot}-bootstrap"),
                           mount(f"gateway/{slot}/leaf.pem", f"/run/trust/{slot}.pem")]
        gateway_config["workers"][slot] = {"host": w, "port": 8743, "pin": pins[slot],
                                           "certificate": f"/run/trust/{slot}.pem",
                                           "bootstrapFile": f"/run/secrets/{slot}-bootstrap"}
        plan["configs"][worker] = {"state": "/state", "host": w, "port": 8743, "gatewayIP": g,
                                   "cohort": environment, "slot": slot,
                                   "bootstrapFile": "/run/secrets/bootstrap", "vaultKeyFile": "/run/secrets/vault",
                                   "trialKeyFile": "/run/secrets/trial" if funded else None}
        uid_base = 22000 if environment == "synthetic" else 31000
        service(worker, uid_base + idx, ["python", "-B", "-m", "backend.hosted_worker", "--config", "/run/config.json"],
                {private: w}, [mount(f"{worker}/config.json", "/run/config.json"),
                               mount(f"{worker}/state", "/state", False),
                               *[mount(f"{worker}/{f}", "/run/secrets/" + f) for f in (("bootstrap", "vault", "trial") if funded else ("bootstrap", "vault"))]])
        services[worker]["extra_hosts"] = [f"api.openai.com={r}"]
        # Synthetic b/c are never provider-enabled: no key, relay, uplink,
        # target record or permitted worker egress. They still exercise the
        # authenticated gateway and isolated state model-free.
        if funded:
            plan["targets"][relay] = target_record(environment, slot, str(ip), verified_at, expires)
            service(relay, uid_base + 10 + idx, ["python", "-B", "-m", "backend.hosted_deploy_runtime", "relay",
                     "--host", r, "--port", "443", "--source", w, "--target-file", "/run/provider-target/target.json",
                     "--target-port", "443", "--cohort", environment, "--slot", slot],
                    {private: r, uplink: addr(20 + idx, 2)}, [mount(f"{relay}/provider-target", "/run/provider-target")], relay=True)
            services[relay]["networks"][uplink]["gw_priority"] = 1
            plan["nft"][relay] = rules([(w, "443")], [("@provider4", "443")], provider=True)
        plan["nft"][worker] = rules([(g, "8743"), ("127.0.0.1", "32768-65535")],
                                   [*([(r, "443")] if funded else []), ("127.0.0.1", "32768-65535")])

    plan["configs"]["gateway"] = gateway_config
    service("gateway", uid_base + 20,
            ["python", "-B", "-m", "backend.hosted", "serve", "--config", "/run/config.json"],
            gateway_links, gateway_mounts,
            ports=[f"127.0.0.1:{plan['hostIngressPort']}:8744"])
    service("ingress-adapter", uid_base + 21,
            ["python", "-B", "-m", "backend.hosted_deploy_runtime", "relay",
             "--host", addr(1, 2), "--port", "8744", "--source", addr(1, 1),
             "--target", "127.0.0.1", "--target-port", "8743"], {}, [], netns="gateway")
    plan["nft"]["gateway"] = rules([(addr(1, 1), "8744"), ("127.0.0.1", "8743")],
                                  [*gw_worker_allow, ("127.0.0.1", "8743")])
    return plan


def validate(plan):
    if not isinstance(plan, dict):
        raise ValueError("plan object required")
    expected = build_plan(plan["environment"], plan["compose"]["services"]["gateway"]["image"],
                          plan["authority"], plan["providerIPv4"],
                          {s: plan["configs"]["gateway"]["workers"][s]["pin"] for s in SLOTS},
                          plan["providerVerifiedAt"], plan["providerExpires"])
    if plan != expected:
        raise ValueError("noncanonical or unsafe deployment plan")


def bundle_files(plan):
    def encoded(value):
        return json.dumps(value, sort_keys=True, indent=2) + "\n"
    return {"plan.json": encoded(plan), "compose.json": encoded(plan["compose"]),
            "required-route.json": encoded(plan["ingressRoute"]),
            **{f"{s}.json": encoded(c) for s, c in plan["configs"].items()},
            **{f"{s}-target.json": encoded(c) for s, c in plan["targets"].items()},
            **{f"{s}.nft": c for s, c in plan["nft"].items()}}


def write_plan(plan, destination):
    validate(plan)
    destination.mkdir(mode=0o700, parents=False, exist_ok=False)
    for name, content in bundle_files(plan).items():
        with (destination / name).open("x") as file:
            file.write(content)
        (destination / name).chmod(0o600)


def validate_bundle(directory):
    if directory.is_symlink() or not directory.is_dir():
        raise ValueError("regular plan directory required")
    origin = directory / "plan.json"
    if origin.is_symlink() or not origin.is_file():
        raise ValueError("regular plan file required")
    plan = json.loads(origin.read_text())
    validate(plan)
    expected = bundle_files(plan)
    if set(p.name for p in directory.iterdir()) != set(expected):
        raise ValueError("unexpected deployment artifact")
    for name, content in expected.items():
        actual = directory / name
        if actual.is_symlink() or not actual.is_file() or actual.read_bytes() != content.encode():
            raise ValueError("deployment artifact differs from validated plan")
    return plan


def build_refresh(plan, slot, ip, verified_at, expires, now):
    validate(plan)
    record = target_record(plan["environment"], slot, ip, verified_at, expires)
    if "relay-" + slot not in plan["targets"]:
        raise ValueError("synthetic spare has no provider relay")
    # Apply only in a narrowly bounded window, subtract it from kernel TTL.
    # Otherwise a delayed transaction can outlive the verified DNS answer.
    if type(now) is not int or not verified_at <= now or expires - now <= 3:
        raise ValueError("fresh address observation with sufficient TTL required")
    apply_before = now + 2
    timeout = expires - apply_before
    return {"planSHA256": hashlib.sha256(bundle_files(plan)["plan.json"].encode()).hexdigest(),
            "relay": "relay-" + slot, "target": record,
            "generatedAt": now, "applyBefore": apply_before, "timeoutSeconds": timeout}


def refresh_files(refresh):
    record = refresh["target"]
    return {
        "refresh.json": json.dumps(refresh, sort_keys=True, indent=2) + "\n",
        "target.json": json.dumps(record, sort_keys=True, indent=2) + "\n",
        "replace-provider.nft": ("flush set inet photo_hosted provider4\n"
                                 f"add element inet photo_hosted provider4 {{ {record['ipv4']} timeout {refresh['timeoutSeconds']}s }}\n")
    }


def write_refresh(plan, refresh, destination):
    record = refresh["target"]
    if refresh != build_refresh(plan, record["slot"], record["ipv4"], record["verifiedAt"], record["expires"], refresh["generatedAt"]):
        raise ValueError("noncanonical refresh")
    destination.mkdir(mode=0o700, parents=False, exist_ok=False)
    for name, content in refresh_files(refresh).items():
        (destination / name).write_text(content)
        (destination / name).chmod(0o600)


def validate_refresh(plan, path, now):
    if path.is_symlink() or not path.is_dir() or (path / "refresh.json").is_symlink() or not (path / "refresh.json").is_file():
        raise ValueError("regular refresh bundle required")
    refresh = json.loads((path / "refresh.json").read_text())
    record = refresh["target"]
    expected = build_refresh(plan, record["slot"], record["ipv4"], record["verifiedAt"], record["expires"], refresh["generatedAt"])
    if refresh != expected or not refresh["generatedAt"] <= now < refresh["applyBefore"]:
        raise ValueError("noncanonical or expired refresh")
    files = refresh_files(expected)
    if set(p.name for p in path.iterdir()) != set(files):
        raise ValueError("unexpected refresh artifact")
    for name, content in files.items():
        file = path / name
        if file.is_symlink() or not file.is_file() or file.read_bytes() != content.encode():
            raise ValueError("modified refresh artifact")
    return expected


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    generate = sub.add_parser("plan")
    generate.add_argument("--environment", required=True)
    generate.add_argument("--image", required=True)
    generate.add_argument("--authority", required=True)
    generate.add_argument("--provider-ip", required=True)
    generate.add_argument("--public-pins", type=Path, required=True)
    generate.add_argument("--verified-at", type=int, required=True)
    generate.add_argument("--expires", type=int, required=True)
    generate.add_argument("--out", type=Path, required=True)
    check = sub.add_parser("validate")
    check.add_argument("plan", type=Path)
    refresh = sub.add_parser("refresh")
    refresh.add_argument("plan", type=Path)
    refresh.add_argument("--slot", required=True)
    refresh.add_argument("--provider-ip", required=True)
    refresh.add_argument("--verified-at", type=int, required=True)
    refresh.add_argument("--expires", type=int, required=True)
    refresh.add_argument("--out", type=Path, required=True)
    verify = sub.add_parser("validate-refresh")
    verify.add_argument("plan", type=Path)
    verify.add_argument("refresh", type=Path)
    args = parser.parse_args()
    if args.action == "plan":
        write_plan(build_plan(args.environment, args.image, args.authority, args.provider_ip,
                              json.loads(args.public_pins.read_text()), args.verified_at, args.expires), args.out)
    elif args.action == "validate":
        validate_bundle(args.plan)
    elif args.action == "refresh":
        plan = validate_bundle(args.plan)
        write_refresh(plan, build_refresh(plan, args.slot, args.provider_ip, args.verified_at, args.expires, int(time.time())), args.out)
    else:
        validate_refresh(validate_bundle(args.plan), args.refresh, int(time.time()))


if __name__ == "__main__":
    main()
