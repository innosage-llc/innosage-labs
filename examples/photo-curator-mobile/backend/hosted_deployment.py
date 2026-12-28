"""Offline deterministic hosted-beta Compose + namespace nft plan generator."""
import argparse
import ipaddress
import json
from pathlib import Path
import re


SLOTS = "abc"
IMAGE = re.compile(r"[a-zA-Z0-9./:_-]+@sha256:[a-f0-9]{64}\Z")
PIN = re.compile(r"[a-f0-9]{64}\Z")
AUTHORITY = "photo-curator-staging.innosage.co"


def rules(inbound, outbound):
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
                         chain("input", "saddr", inbound, outbound),
                         chain("output", "daddr", outbound, inbound),
                         "  chain forward { type filter hook forward priority -100; policy drop; }",
                         "}", ""])


def build_plan(environment, image, authority, provider_ip, pins, verified_at, expires):
    if environment not in ("synthetic", "testers"):
        raise ValueError("exact environment required")
    # Explicit image digest, one reviewed authority and distinct roots per cohort.
    if not isinstance(image, str) or not IMAGE.fullmatch(image):
        raise ValueError("immutable image digest required")
    if authority != AUTHORITY:
        raise ValueError("exact reviewed staging authority required")
    ip = ipaddress.IPv4Address(provider_ip)
    if not ip.is_global or ip.is_multicast or ip.is_reserved:
        raise ValueError("independently verified public provider IPv4 required")
    if type(verified_at) is not int or type(expires) is not int or verified_at <= 0 or not 0 < expires - verified_at <= 86400:
        raise ValueError("bounded provider address verification TTL required")
    if not isinstance(pins, dict) or set(pins) != set(SLOTS) or any(not isinstance(p, str) or not PIN.fullmatch(p) for p in pins.values()) or len(set(pins.values())) != 3:
        raise ValueError("three distinct public leaf SHA256 pins required")
    base = 29 if environment == "synthetic" else 30
    root = f"/srv/photo-curator/{environment}"
    prefix = f"photo-curator-{environment}"
    plan = {"environment": environment, "authority": authority, "providerIPv4": str(ip),
            "providerVerifiedAt": verified_at, "providerExpires": expires,
            "compose": {"name": prefix, "services": {}, "networks": {}},
            "configs": {}, "nft": {}, "hostIngressPort": 18743 if environment == "synthetic" else 18744}
    # A single exact existing Caddy site must select ONE cohort. This is
    # a declarative handoff only, not an installed route or exclusivity proof.
    plan["ingressRoute"] = {
        "authority": AUTHORITY, "cohort": environment,
        "upstream": f"127.0.0.1:{plan['hostIngressPort']}",
        "exclusive": True,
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
        s = {"image": image, "user": f"{uid}:{uid}", "read_only": True, "init": True,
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
    for idx, slot in enumerate(SLOTS):
        subnet = 10 + idx
        private = "private-" + slot
        uplink = "uplink-" + slot
        network(private, subnet, True)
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
                                   "bootstrapFile": "/run/secrets/bootstrap", "vaultKeyFile": "/run/secrets/vault",
                                   "trialKeyFile": "/run/secrets/trial"}
        uid_base = 21000 if environment == "synthetic" else 31000
        service(worker, uid_base + idx, ["python", "-B", "-m", "backend.hosted_worker", "--config", "/run/config.json"],
                {private: w}, [mount(f"{worker}/config.json", "/run/config.json"),
                               mount(f"{worker}/state", "/state", False),
                               *[mount(f"{worker}/{f}", "/run/secrets/" + f) for f in ("bootstrap", "vault", "trial")]])
        services[worker]["extra_hosts"] = [f"api.openai.com={r}"]
        # TCP only, fixed provider destination; no resolution or higher-layer proxy.
        service(relay, uid_base + 10 + idx, ["python", "-B", "-m", "backend.hosted_deploy_runtime", "relay",
                 "--host", r, "--port", "443", "--source", w, "--target", str(ip), "--target-port", "443", "--target-expiry", str(expires)],
                {private: r, uplink: addr(20 + idx, 2)}, [], relay=True)
        services[relay]["networks"][uplink]["gw_priority"] = 1
        plan["nft"][worker] = rules([(g, "8743"), ("127.0.0.1", "32768-65535")],
                                   [(r, "443"), ("127.0.0.1", "32768-65535")])
        plan["nft"][relay] = rules([(w, "443")], [(str(ip), "443")])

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
            "caddy-route.caddy": (f"# Only inside existing {AUTHORITY} site block; one active cohort.\n"
                                  f"reverse_proxy {plan['ingressRoute']['upstream']}\n"),
            **{f"{s}.json": encoded(c) for s, c in plan["configs"].items()},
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
    args = parser.parse_args()
    if args.action == "plan":
        write_plan(build_plan(args.environment, args.image, args.authority, args.provider_ip,
                              json.loads(args.public_pins.read_text()), args.verified_at, args.expires), args.out)
    else:
        validate_bundle(args.plan)


if __name__ == "__main__":
    main()
