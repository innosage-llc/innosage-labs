"""Real nonroot startup on disposable Docker named volumes, entirely network-none.

No deployment, policy activation, pairing, model invocation or real credentials.
The worker bind/source addresses are loopback only for this fixture; no host or
bridge port is published. The source-generated mount/file ownership contract
and shipping role entrypoints are used, with synthetic configuration contents.
"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import ssl
import subprocess
import sys
import tempfile
import time
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from backend import docker_native_deployment as native
from backend import hosted_deployment as baseline


def docker(*args, data=None, check=True):
    proc = subprocess.run(["docker", *args], input=data, text=True,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=90)
    if check and proc.returncode:
        # Do not expose container logs/arguments containing synthetic material.
        raise RuntimeError(f"Docker {args[0]} failed ({proc.returncode})")
    return proc


def require(condition, label):
    if not condition:
        raise RuntimeError(label)


# The operator owns only the dedicated fixture volumes mounted in /fixture.
PROVISION = """
import json, os, stat, sys
from pathlib import Path
for name, spec in json.load(sys.stdin).items():
    root = Path('/fixture') / name
    for filename, item in spec['files'].items():
        path = root / filename
        with path.open('x') as stream:
            stream.write(item['contents'])
        os.chmod(path, int(item['mode'], 8))
        os.chown(path, item['uid'], item['gid'])
        st = path.stat()
        assert (st.st_uid, st.st_gid, stat.S_IMODE(st.st_mode)) == (
            item['uid'], item['gid'], int(item['mode'], 8))
    os.chmod(root, int(spec['mode'], 8))
    os.chown(root, spec['uid'], spec['gid'])
    st = root.stat()
    assert (st.st_uid, st.st_gid, stat.S_IMODE(st.st_mode)) == (
        spec['uid'], spec['gid'], int(spec['mode'], 8))
"""

# Actual module entrypoints, not replacements for their strict file readers.
# Start the service in the private container; wait for the listener, and stop
# the child even on failure. Worker returns only its synthetic public leaf.
START = """
import http.client, json, os, ssl, subprocess, sys, time
from pathlib import Path
role = sys.argv[1]
if role == 'gateway':
    args = [sys.executable,'-B','-m','backend.hosted','serve','--config','/run/role-config/config.json']
else:
    args = [sys.executable,'-B','-m','backend.hosted_worker','--config','/run/role-config/config.json']
p = subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
try:
    until = time.monotonic()+12
    while time.monotonic()<until:
        if p.poll() is not None:
            raise RuntimeError('role startup rejected')
        try:
            if role == 'gateway':
                c = http.client.HTTPConnection('127.0.0.1',8743,timeout=.5)
                c.request('GET','/not-a-route',headers={'Host':'photo-curator-staging.innosage.co:8443'})
                r = c.getresponse()
                assert r.status == 404
                c.close()
                print('READY')
            else:
                context = ssl.create_default_context(cafile='/state/identity.pem')
                c = http.client.HTTPSConnection('127.0.0.1',8743,context=context,timeout=.5)
                c.connect()
                print(ssl.DER_cert_to_PEM_cert(c.sock.getpeercert(binary_form=True)))
                c.close()
            break
        except (OSError, FileNotFoundError):
            time.sleep(.1)
    else:
        raise RuntimeError('role listener unavailable')
finally:
    p.terminate()
    try:
        p.wait(timeout=5)
    except subprocess.TimeoutExpired:
        p.kill()
        p.wait()
"""


def run_fixture(image, tester_inputs=None):
    project = "pc-role-fixture-" + uuid.uuid4().hex
    label = "pc.role.fixture=" + project
    require(docker("image", "inspect", image, "--format", "{{.Id}}").stdout.strip() == image,
            "immutable local runtime image required")
    volumes = {}
    containers = []
    token = {slot: slot * 43 for slot in "abc"}
    # A valid-shaped but entirely fixture-only Fernet key; no provider key.
    vault = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="
    synthetic_ip = "8.8.8.8"  # Plan value only; no DNS/egress.
    now = int(time.time())

    def make_plan(pins):
        base = baseline.build_plan("testers" if tester_inputs else "synthetic", image, baseline.AUTHORITY, synthetic_ip,
                                   pins, now, now+600)
        policy = "sha256:" + "2"*64
        if policy == image:
            policy = "sha256:" + "3"*64
        plan = native.build_plan(base, policy, storage_mode="named-volumes-v1",
                                 ingress_mode=native.CONNECTOR)
        native.validate(plan)
        return base, plan

    def run(role, mounts, user, command, data=None, operator=False):
        name = project + "-" + role + "-" + uuid.uuid4().hex[:8]
        containers.append(name)
        opts = ["run", "--rm", "--name", name, "--label", label, "--pull", "never",
                "--network", "none", "--read-only", "--cap-drop", "ALL",
                "--security-opt", "no-new-privileges", "--user", user,
                "--memory", "384m", "--memory-swap", "384m", "--pids-limit", "64",
                "--cpus", ".5", "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=32m,mode=1777"]
        if operator:
            opts += ["--cap-add", "CHOWN", "--cap-add", "FOWNER"]
        for vol, path, ro in mounts:
            opts += ["--mount", f"type=volume,source={vol},destination={path},volume-nocopy"
                     + (",readonly" if ro else "")]
        if data is not None:
            opts += ["-i"]
        return docker(*opts, image, *command, data=data).stdout

    def provision(role, plan, values):
        service = plan["compose"]["services"][role]
        layout = plan["volumeLayout"]
        specs = {}
        mounts = []
        # Guard volumes deliberately excluded: this is no-network startup
        # regression only, not qualification of namespaces or release gates.
        for mount in service["volumes"]:
            target, source = mount["target"], mount["source"]
            if target == "/run/start-gate":
                continue
            spec = json.loads(json.dumps(layout[source]))
            for item in spec["files"].values():
                item["contents"] = values[item["source"]]
                item.setdefault("uid", spec["uid"])
                item.setdefault("gid", spec["gid"])
            vol = project + "-" + source
            require(vol not in volumes, "duplicate fixture volume")
            docker("volume", "create", "--label", label, vol)
            volumes[vol] = True
            require(docker("volume", "inspect", "--format",
                           '{{index .Labels "pc.role.fixture"}}', vol).stdout.strip() == project,
                    "fixture volume ownership mismatch")
            specs[source] = spec
            mounts.append((vol, target, mount["read_only"]))
        provision_mounts = [(project+"-"+source, "/fixture/"+source, False) for source in specs]
        run(role+"-init", provision_mounts, "0:0", ["python", "-B", "-c", PROVISION],
            data=json.dumps(specs), operator=True)
        return service, mounts

    try:
        base, plan = make_plan({s:s*64 for s in "abc"})
        leaves = {}
        for slot in "abc":
            role = "worker-" + slot
            config = dict(base["configs"][role], host="127.0.0.1", gatewayIP="127.0.0.1")
            values = {role+"/config.json": json.dumps(config), role+"/bootstrap": token[slot],
                      role+"/vault": vault, role+"/trial": "fixture-disabled-no-provider-key"}
            if tester_inputs:
                values.update({key: tester_inputs[key] for key in values if key != role+"/config.json"})
            service, mounts = provision(role, plan, values)
            public = run(role, mounts, service["user"], ["python", "-B", "-c", START, role])
            require(public.count("-----BEGIN CERTIFICATE-----") == 1
                    and "PRIVATE KEY" not in public, "worker TLS listener not verified")
            leaves[slot] = public.strip()+"\n"
            print(f"PASS {role}: shipping CLI, private config/secrets and TLS listener", flush=True)
        base, plan = make_plan({s:hashlib.sha256(ssl.PEM_cert_to_DER_cert(pem)).hexdigest()
                                for s,pem in leaves.items()})
        cfg = base["configs"]["gateway"]
        values = {"gateway/config.json": json.dumps(cfg)}
        if tester_inputs:
            values["gateway/project"] = tester_inputs["gateway/project"]
        for s in "abc":
            values[f"gateway/{s}/bootstrap"] = tester_inputs[f"worker-{s}/bootstrap"] if tester_inputs else token[s]
            values[f"gateway/{s}/leaf.pem"] = leaves[s]
        service, mounts = provision("gateway", plan, values)
        # The one-shot initialization invite digest fixture is supplied through
        # container stdin, materialized within the nonroot container's tmpfs.
        invite = {s:{"digest":hashlib.sha256(("fixture-invite-"+s).encode()).hexdigest(),
                     "expires": now+600} for s in "abc"}
        init = """
import json, os, subprocess, sys
from pathlib import Path
p=Path('/tmp/fixture-invites.json')
os.umask(0o077)
p.write_text(json.dumps(json.load(sys.stdin)))
subprocess.run([sys.executable,'-B','-m','backend.hosted','initialize',
                '--config','/run/role-config/config.json','--invites',str(p)],check=True)
p.unlink()
"""
        if tester_inputs:
            run("gateway-registry", mounts, service["user"], ["python", "-B", "-m", "backend.hosted",
                "initialize", "--config", "/run/role-config/config.json"])
        else:
            run("gateway-registry", mounts, service["user"], ["python", "-B", "-c", init],
                data=json.dumps(invite))
        received = run("gateway", mounts, service["user"], ["python", "-B", "-c", START, "gateway"])
        require(received.strip() == "READY", "gateway listener not verified")
        print("PASS gateway: shipping initialization and serve on isolated loopback", flush=True)
    finally:
        # Only auto-created exact fixture objects, verified by unique label.
        for name in containers:
            owner = docker("inspect", "--format", '{{index .Config.Labels "pc.role.fixture"}}',
                           name, check=False)
            if owner.returncode == 0 and owner.stdout.strip() == project:
                docker("rm", "-f", name)
        for vol in volumes:
            owner = docker("volume", "inspect", "--format", '{{index .Labels "pc.role.fixture"}}',
                           vol, check=False)
            if owner.returncode == 0 and owner.stdout.strip() == project:
                docker("volume", "rm", vol)
        require(not docker("ps", "-aq", "--filter", "label="+label).stdout.strip()
                and not docker("volume", "ls", "-q", "--filter", "label="+label).stdout.strip(),
                "fixture cleanup incomplete")
    print("PASS role-file startup fixture: four roles, ephemeral named-volume cleanup")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runtime-image", required=True)
    args = parser.parse_args()
    if not re.fullmatch(r"sha256:[0-9a-f]{64}", args.runtime_image):
        parser.error("immutable local runtime image required")
    run_fixture(args.runtime_image)
    # Prove the project setup reaches the shipping worker and gateway CLI file
    # readers. Nothing from the fake operator reference goes into an image.
    from fixtures.hosted import prepare_fixture
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory)
        _, prepared = prepare_fixture(root, 500)
        private = {"gateway/project": (prepared / "gateway/project").read_text()}
        for slot in "abc":
            role = "worker-" + slot
            for name in ("bootstrap", "vault", "trial"):
                source = prepared if name == "trial" else root
                private[role + "/" + name] = (source / role / name).read_text()
        run_fixture(args.runtime_image, private)


if __name__ == "__main__":
    main()
