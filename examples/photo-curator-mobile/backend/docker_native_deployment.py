"""Versioned Docker-native namespace control. Never changes the native Linux plan."""
import argparse
import copy
import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import time

from backend import hosted_deployment as native
from backend.verified_dns import provider_record

MODE = "compose-netns-controller-v1"
DIRECT = "direct-internal-v1"
CONNECTOR = "loopback-connector-v1"


def encoded(value):
    return (json.dumps(value, sort_keys=True, indent=2) + "\n").encode()


def digest(value):
    return hashlib.sha256(encoded(value)).hexdigest()


def scoped_root(value, environment):
    if not isinstance(value, str) or any(ord(c) < 32 for c in value) or "\\" in value:
        raise ValueError("explicit POSIX app root required")
    p = PurePosixPath(value)
    if (not p.is_absolute() or str(p) != value or ".." in p.parts
            or p.parts[-2:] != ("photo-curator", environment)
            or len(p.parts) < 4):
        raise ValueError("exact private app/cohort root required")
    return value


def build_plan(base, policy_image, mount_root=None, storage_mode="bind-v1", ingress_mode=DIRECT):
    native.validate(base)
    if storage_mode == "bind-v1":
        root = scoped_root(mount_root, base["environment"])
    elif storage_mode == "named-volumes-v1" and mount_root is None:
        root = None
    else:
        raise ValueError("explicit supported storage mode required")
    if not isinstance(policy_image, str) or not (
            native.LOCAL_IMAGE.fullmatch(policy_image) or native.REPO_IMAGE.fullmatch(policy_image)):
        raise ValueError("immutable policy image required")
    if policy_image == base["compose"]["services"]["gateway"]["image"]:
        raise ValueError("separate minimal policy image required")
    compose = copy.deepcopy(base["compose"])
    default_root = "/srv/photo-curator/" + base["environment"]
    services = compose["services"]
    namespace_policies = copy.deepcopy(base["nft"])
    if ingress_mode == CONNECTOR:
        # Docker Desktop may silently omit a requested port publication on
        # internal-only bridges. Keep the credential-bearing gateway internal.
        # Only a separate no-state fixed TCP connector has the host-inlet link;
        # its independently enforced policy forbids every other egress.
        cohort = base["environment"]
        octet = 29 if cohort == "synthetic" else 30
        addr = lambda n, last: f"172.{octet}.{n}.{last}"
        gateway, inlet, connector = addr(1, 2), addr(2, 2), addr(1, 3)
        inlet_gateway = addr(2, 1)
        compose["networks"]["host-inlet"] = {"driver": "bridge", "internal": False, "enable_ipv6": False,
                            "ipam": {"config": [{"subnet": addr(2, 0) + "/24", "gateway": inlet_gateway}]}}
        services["gateway"].pop("ports")
        # The old loopback adapter is still in the gateway's namespace.
        # It now accepts only the dedicated connector peer, never a bridge CIDR.
        command = services["ingress-adapter"]["command"]
        old_source = command.index("--source") + 1
        if command[old_source] != addr(1, 1):
            raise ValueError("unexpected baseline adapter source")
        command[old_source] = connector
        app = copy.deepcopy(services["relay-a"])
        uid = (21000 if cohort == "synthetic" else 31000) + 22
        app.update(user=f"{uid}:{uid}", pids_limit=96, mem_limit="128m", cpus=.25,
                   command=["python", "-B", "-m", "backend.hosted_deploy_runtime", "guard",
                            "--marker", "/run/start-gate/allow.json", "--label", "ingress-connector", "--",
                            "python", "-B", "-m", "backend.hosted_deploy_runtime", "relay",
                            "--host", inlet, "--port", "8745", "--source", inlet_gateway,
                            "--target", gateway, "--target-port", "8744"],
                   volumes=[{"type": "bind", "source": default_root + "/gates/ingress-connector",
                             "target": "/run/start-gate", "read_only": True, "bind": {"create_host_path": False}}],
                   networks={"ingress": {"ipv4_address": connector},
                             "host-inlet": {"ipv4_address": inlet, "gw_priority": 1}},
                   sysctls={"net.ipv4.ip_unprivileged_port_start": "1024",
                            "net.ipv6.conf.all.disable_ipv6": "1"},
                   ports=[f"127.0.0.1:{base['hostIngressPort']}:8745"])
        services["ingress-connector"] = app
        # Rebuild the existing rule from the same exact static bindings; no
        # worker/relay route is changed and this bridge is never used by them.
        worker_allow = [(base["configs"]["gateway"]["workers"][s]["host"], "8743") for s in "abc"]
        namespace_policies["gateway"] = native.rules([(connector, "8744"), ("127.0.0.1", "8743")],
                                                    [*worker_allow, ("127.0.0.1", "8743")])
        namespace_policies["ingress-connector"] = native.rules([(inlet_gateway, "8745")], [(gateway, "8744")])
        ingress = {"mode": CONNECTOR, "expectedHostSource": inlet_gateway, "hostPort": base["hostIngressPort"],
                   "connectorAddress": inlet, "connectorPrivateAddress": connector, "gatewayAddress": gateway}
    elif ingress_mode == DIRECT:
        ingress = {"mode": DIRECT, "hostPort": base["hostIngressPort"]}
    else:
        raise ValueError("explicit supported ingress model required")
    layout = {}
    if storage_mode == "named-volumes-v1":
        compose["volumes"] = {}

    def named(name, target, read_only, files, uid=0, gid=0, mode="0700"):
        prior = layout.get(name)
        spec = {"uid": uid, "gid": gid, "mode": mode, "files": files}
        if prior is not None and prior != spec:
            raise ValueError("conflicting named volume ownership/layout")
        layout[name] = spec
        compose["volumes"][name] = {}
        return {"type": "volume", "source": name, "target": target,
                "read_only": read_only, "volume": {"nocopy": True}}

    for label, service in services.items():
        # Do not let this app reserve unbounded additional VM swap.
        service["memswap_limit"] = service["mem_limit"]
        if storage_mode == "bind-v1":
            for volume in service["volumes"]:
                if not volume["source"].startswith(default_root + "/"):
                    raise ValueError("unexpected baseline mount")
                volume["source"] = root + volume["source"][len(default_root):]
            continue
        uid, gid = map(int, service["user"].split(":"))
        updated = []
        # Runtime secret_file() rejects group/other access and checks the
        # effective UID. The containing directory remains operator-owned.
        def private_input(source):
            return {"source": source, "uid": uid, "gid": gid, "mode": "0400"}

        secret_files, trust_files = {}, {}
        for volume in service["volumes"]:
            src, target, ro = volume["source"], volume["target"], volume["read_only"]
            if not src.startswith(default_root + "/"):
                raise ValueError("unexpected baseline mount")
            relative = src[len(default_root) + 1:]
            if target == "/run/start-gate":
                updated.append(named("gate-" + label, target, True,
                                     {"allow.json": {"source": "independent-verified-marker", "mode": "0440"}},
                                     0, uid, "2750"))
            elif target == "/run/config.json":
                updated.append(named(label + "-config", "/run/role-config", True,
                                     {"config.json": private_input(relative)},
                                     0, uid, "2750"))
                service["command"] = ["/run/role-config/config.json" if x == target else x for x in service["command"]]
            elif target == "/state":
                updated.append(named(label + "-state", target, False, {}, uid, uid))
            elif target == "/run/provider-target":
                updated.append(named(label + "-target", target, True, {}, 0, uid, "2750"))
            elif target.startswith("/run/secrets/"):
                secret_files[target.rsplit("/", 1)[-1]] = private_input(relative)
            elif target.startswith("/run/trust/"):
                trust_files[target.rsplit("/", 1)[-1]] = {"source": relative, "mode": "0440"}
            else:
                raise ValueError("unknown private role mount")
        if secret_files:
            updated.append(named(label + "-secrets", "/run/secrets", True, secret_files, 0, uid, "2750"))
        if trust_files:
            updated.append(named(label + "-trust", "/run/trust", True, trust_files, 0, uid, "2750"))
        service["volumes"] = updated

    def mount(path, target, read_only):
        return {"type": "bind", "source": root + "/" + path, "target": target,
                "read_only": read_only, "bind": {"create_host_path": False}}

    for label in namespace_policies:
        relay = label.startswith("relay-")
        controller = {"image": policy_image, "pull_policy": "never", "user": "0:0",
                      "read_only": True, "init": True, "privileged": False,
                      "cap_drop": ["ALL"], "cap_add": ["NET_ADMIN"],
                      "security_opt": ["no-new-privileges:true"],
                      "network_mode": "service:" + label, "restart": "no",
                      "pids_limit": 32, "mem_limit": "128m", "memswap_limit": "128m", "cpus": 0.25,
                      "tmpfs": ["/tmp:rw,noexec,nosuid,nodev,size=16m,mode=1777"],
                      "environment": {"PYTHONDONTWRITEBYTECODE": "1", "PYTHONUNBUFFERED": "1"},
                      "logging": {"driver": "local", "options": {"max-size": "1m", "max-file": "2"}},
                      "command": ["python", "-B", "-m", "backend.netpolicy_controller", "--label", label],
                      "volumes": ([mount("policy-plan", "/run/policy-plan", True),
                                   mount("policy/" + label + "/input", "/run/policy-input", True),
                                   mount("policy/" + label + "/output", "/run/policy-output", False)]
                                  if storage_mode == "bind-v1" else [
                                   named("policy-plan", "/run/policy-plan", True,
                                         {"plan.json": {"source": "canonical-native-plan", "mode": "0400"}}),
                                   named("policy-" + label + "-input", "/run/policy-input", True, {}),
                                   named("policy-" + label + "-output", "/run/policy-output", False, {})])}
        if relay:
            # Root owns the directory, setgid group is the relay UID, mode
            # 2750. Only the helper can publish; the relay's existing mount
            # remains RO. No CHOWN or other Linux capability is granted.
            uid = services[label]["user"].split(":")[0]
            controller["group_add"] = [uid]
            controller["volumes"].append(
                mount(label + "/provider-target", "/run/provider-target", False) if storage_mode == "bind-v1"
                else named(label + "-target", "/run/provider-target", False, {}, 0, int(uid), "2750"))
        services["netpolicy-" + label] = controller
    return {"networkControlMode": MODE, "baselineSHA256": digest(base), "baseline": base,
            "policyImage": policy_image, "storageMode": storage_mode, "mountRoot": root,
            "volumeLayout": layout, "namespacePolicies": namespace_policies,
            "ingress": ingress, "compose": compose}


def validate(plan):
    if not isinstance(plan, dict) or plan != build_plan(plan["baseline"], plan["policyImage"], plan["mountRoot"], plan["storageMode"], plan["ingress"]["mode"]):
        raise ValueError("noncanonical Docker-native plan")


def challenge_labels(label):
    return ("gateway", "ingress-adapter") if label == "gateway" else (label,)


def prepare_request(plan, label, namespace, challenges, observed_at):
    validate(plan)
    if label not in plan["namespacePolicies"] or type(namespace) is not int or namespace <= 0:
        raise ValueError("exact target namespace required")
    if (not isinstance(challenges, dict) or set(challenges) != set(challenge_labels(label))
            or any(not isinstance(v, str) or not native.PIN.fullmatch(v) for v in challenges.values())
            or len(set(challenges.values())) != len(challenges) or type(observed_at) is not int or observed_at <= 0):
        raise ValueError("fresh exact app guard challenges required")
    return {"planSHA256": digest(plan), "label": label, "namespace": namespace,
            "challenges": challenges, "observedAt": observed_at}


def validate_prepare(plan, request, label, namespace, now):
    if (not isinstance(request, dict) or
            request != prepare_request(plan, label, namespace, request["challenges"], request["observedAt"])
            or not 0 <= now - request["observedAt"] < 120):
        raise ValueError("wrong or expired namespace prepare request")
    return request


def build_refresh(plan, prepared, slot, ip, verified_at, expires, now):
    validate(plan)
    label = "relay-" + slot
    # The old prepare observation need not remain within 120s after successful
    # initialization. The active controller retains the actual accepted bytes.
    if prepared != prepare_request(plan, label, prepared["namespace"], prepared["challenges"], prepared["observedAt"]):
        raise ValueError("wrong prepare identity")
    return {"planSHA256": digest(plan), "prepareSHA256": digest(prepared),
            "namespace": prepared["namespace"], "label": label,
            "refresh": native.build_refresh(plan["baseline"], slot, ip, verified_at, expires, now)}


def validate_refresh(plan, prepared, value, label, namespace, now):
    refresh = value["refresh"]
    target = refresh["target"]
    if (prepared["namespace"] != namespace or label != "relay-" + target["slot"]
            or value != build_refresh(plan, prepared, target["slot"], target["ipv4"],
                                      target["verifiedAt"], target["expires"], refresh["generatedAt"])
            or not refresh["generatedAt"] <= now < refresh["applyBefore"]):
        raise ValueError("wrong or expired native refresh")
    return refresh


def bundle_files(plan):
    validate(plan)
    return {"plan.json": encoded(plan), "compose.json": encoded(plan["compose"]),
            **{name: content.encode() for name, content in native.bundle_files(plan["baseline"]).items()
               if name not in ("plan.json", "compose.json") and not name.endswith(".nft")},
            **{name + ".nft": policy.encode() for name, policy in plan["namespacePolicies"].items()}}


def write_bundle(plan, destination):
    destination.mkdir(mode=0o700, parents=False, exist_ok=False)
    for name, data in bundle_files(plan).items():
        with (destination / name).open("xb") as stream:
            stream.write(data)
        (destination / name).chmod(0o600)


def read_bundle(destination):
    if destination.is_symlink() or not destination.is_dir():
        raise ValueError("regular native bundle required")
    file = destination / "plan.json"
    if file.is_symlink() or not file.is_file():
        raise ValueError("regular plan required")
    plan = json.loads(file.read_bytes())
    expected = bundle_files(plan)
    if set(p.name for p in destination.iterdir()) != set(expected):
        raise ValueError("unexpected native bundle artifact")
    for name, data in expected.items():
        actual = destination / name
        if actual.is_symlink() or not actual.is_file() or actual.read_bytes() != data:
            raise ValueError("noncanonical native bundle artifact")
    return plan


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    p = sub.add_parser("plan")
    p.add_argument("baseline", type=Path)
    p.add_argument("--policy-image", required=True)
    p.add_argument("--storage-mode", choices=("bind-v1", "named-volumes-v1"), default="named-volumes-v1")
    p.add_argument("--mount-root")
    p.add_argument("--ingress-mode", choices=(DIRECT,CONNECTOR), default=CONNECTOR)
    p.add_argument("--out", type=Path, required=True)
    v = sub.add_parser("validate")
    v.add_argument("bundle", type=Path)
    q = sub.add_parser("prepare")
    q.add_argument("bundle", type=Path)
    q.add_argument("--label", required=True)
    q.add_argument("--namespace", type=int, required=True)
    q.add_argument("--challenges", type=Path, required=True)
    q.add_argument("--observed-at", type=int, required=True)
    q.add_argument("--out", type=Path, required=True)
    r = sub.add_parser("refresh")
    r.add_argument("bundle", type=Path)
    r.add_argument("--prepared", type=Path, required=True)
    r.add_argument("--slot", required=True)
    r.add_argument("--dns-answer", type=Path, required=True)
    r.add_argument("--verified-at", type=int, required=True)
    r.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    if args.action == "plan":
        write_bundle(build_plan(native.validate_bundle(args.baseline), args.policy_image, args.mount_root, args.storage_mode, args.ingress_mode), args.out)
    elif args.action == "validate":
        read_bundle(args.bundle)
    elif args.action == "prepare":
        plan = read_bundle(args.bundle)
        if args.challenges.is_symlink() or not args.challenges.is_file():
            raise ValueError("regular independently observed challenges required")
        value = prepare_request(plan, args.label, args.namespace,
                                json.loads(args.challenges.read_bytes()), args.observed_at)
        validate_prepare(plan, value, args.label, args.namespace, time.time())
        with args.out.open("xb") as stream:
            stream.write(encoded(value))
        args.out.chmod(0o600)
    else:
        plan = read_bundle(args.bundle)
        if args.prepared.is_symlink() or not args.prepared.is_file():
            raise ValueError("regular verified prepare input required")
        if args.dns_answer.is_symlink() or not args.dns_answer.is_file() or args.dns_answer.stat().st_size > 8192:
            raise ValueError("regular bounded verified DNS answer required")
        ip, verified_at, expires = provider_record(args.dns_answer.read_text(), args.verified_at)
        value = build_refresh(plan, json.loads(args.prepared.read_bytes()), args.slot, ip,
                              verified_at, expires, int(time.time()))
        with args.out.open("xb") as stream:
            stream.write(encoded(value))
        args.out.chmod(0o600)


if __name__ == "__main__":
    main()
