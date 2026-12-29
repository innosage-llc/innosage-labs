"""Disposable shipping gateway/three-worker qualification; never a deployment.

All connections stay on per-worker internal bridges; gateway API is tested
from its own loopback. Uses testers-shaped roles with fake-only credentials,
no relay, external network, published port, ingress or model evidence.
"""
import argparse
import base64
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import ssl
import sys
import time
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from backend import docker_native_deployment as native, hosted_deployment as baseline
from backend.hosted import CONSENT
from scripts.verify_docker_role_files import docker, require, PROVISION


def fixture(image):
    prefix = "pc-private-fixture-" + uuid.uuid4().hex
    label = "pc.private.fixture=" + prefix
    containers, volumes, networks = [], [], []
    def inspect(kind, name):
        return json.loads(docker(kind, "inspect", name).stdout)[0]
    def owned(kind, name):
        obj = inspect(kind, name)
        labels = obj["Config"]["Labels"] if kind == "container" else obj["Labels"]
        require(labels.get("pc.private.fixture") == prefix, "fixture ownership mismatch")
        return obj
    def cmd(*args, data=None):
        return docker(*args, data=data).stdout
    def inventory():
        return [sorted(cmd(*a).splitlines()) for a in (("ps","-aq","--no-trunc"),
                    ("volume","ls","-q"),("network","ls","-q","--no-trunc"))]
    initial = inventory()
    require(inspect("image",image)["Id"] == image, "immutable candidate required")
    now = int(time.time())
    tokens = {s:secrets.token_urlsafe(32) for s in "abc"}
    invites = {s:secrets.token_urlsafe(32) for s in "abc"}

    def plan(pins):
        base = baseline.build_plan("testers", image, baseline.AUTHORITY, "8.8.8.8",pins,now,now+600)
        native_plan = native.build_plan(base, "sha256:"+"2"*64,storage_mode="named-volumes-v1",ingress_mode=native.CONNECTOR)
        native.validate(native_plan)
        return base,native_plan
    def provision(role, spec, values):
        service = spec["compose"]["services"][role]
        layouts = {}
        mounts = []
        for m in service["volumes"]:
            if m["target"] == "/run/start-gate":
                continue
            source=m["source"]
            layout=json.loads(json.dumps(spec["volumeLayout"][source]))
            for item in layout["files"].values():
                item["contents"]=values[item["source"]]
                item.setdefault("uid",layout["uid"])
                item.setdefault("gid",layout["gid"])
            vol=prefix+"-"+source
            cmd("volume","create","--label",label,vol)
            volumes.append(vol)
            owned("volume",vol)
            layouts[source]=layout
            mounts.append((vol,m["target"],m["read_only"]))
        run(role+"-init", "0:0", [(prefix+"-"+s,"/fixture/"+s,False) for s in layouts],
            ["python","-B","-c",PROVISION],data=json.dumps(layouts),operator=True)
        return service,mounts
    def run(role, user, mounts, command, links=(), data=None, operator=False, detached=False):
        name = prefix+"-"+role
        require(name not in containers, "duplicate fixture container")
        opts=["--name",name,"--label",label,"--pull","never","--read-only","--cap-drop","ALL",
            "--security-opt","no-new-privileges","--user",user,"--memory","384m","--memory-swap","384m",
            "--cpus",".5","--pids-limit","64","--tmpfs","/tmp:rw,noexec,nosuid,nodev,size=32m,mode=1777"]
        opts+=["--network", links[0][0],"--ip",links[0][1]] if links else ["--network","none"]
        if operator: opts+=["--cap-add","CHOWN","--cap-add","FOWNER"]
        for vol,target,ro in mounts:
            opts+=["--mount",f"type=volume,source={vol},destination={target},volume-nocopy"+(",readonly" if ro else "")]
        if data is not None: opts+=["-i"]
        if detached:
            cmd("create",*opts,image,*command)
            containers.append(name)
            for net,ip in links[1:]:
                cmd("network","connect","--ip",ip,net,name)
            cmd("start",name)
            obj=owned("container",name)
            require(set(obj["NetworkSettings"]["Networks"])=={n for n,_ in links}
                    and not obj["HostConfig"]["PortBindings"], "unsafe fixture network")
            for net,ip in links:
                require(obj["NetworkSettings"]["Networks"][net]["IPAddress"]==ip,
                        "wrong fixture address")
            require(not any(row.split()[1]=="00000000" for row in
                  cmd("exec",name,"cat","/proc/net/route").splitlines()[1:]),
                  "fixture container unexpectedly has a default route")
            return name
        containers.append(name)
        return cmd("run","--rm",*opts,image,*command,data=data)
    def wait_ready(name,role):
        deadline=time.monotonic()+15
        while time.monotonic()<deadline:
            result=docker("exec",name,"python","-B","-c",
                "from pathlib import Path;print(Path('/state/identity.pem').is_file())" if role!="gateway" else
                "import socket;s=socket.create_connection(('127.0.0.1',8743),1);s.close();print('True')",check=False)
            if result.returncode==0 and result.stdout.strip()=="True": return
            require(owned("container",name)["State"]["Running"], "shipping role unavailable")
            time.sleep(.2)
        raise RuntimeError("shipping role readiness timeout")
    def leaf(name):
        return cmd("exec",name,"python","-B","-c",
            "from pathlib import Path;from cryptography import x509;from cryptography.hazmat.primitives.serialization import Encoding;"
            "print(x509.load_pem_x509_certificate(Path('/state/identity.pem').read_bytes()).public_bytes(Encoding.PEM).decode(),end='')")
    def call(method,path,body=None,token=None,status=200):
        value=json.loads(cmd("exec","-i",gateway,"python","-B","-c",CLIENT,
            data=json.dumps({"method":method,"path":path,"body":body,"token":token,"consent":CONSENT})))
        require(value["status"]==status,f"unexpected HTTP status for {method} {path}: {value['status']}")
        return value["body"]
    try:
        base,spec=plan({s:s*64 for s in "abc"})
        # Fixed candidate private networks, only if none overlap existing Docker networks.
        existing=[ipaddress.ip_network(c["Subnet"]) for name in initial[2]
                  for c in (inspect("network",name)["IPAM"].get("Config") or []) if c.get("Subnet")]
        for s in "abc":
            n=base["compose"]["networks"]["private-"+s]
            subnet=n["ipam"]["config"][0]["subnet"]
            net=ipaddress.ip_network(subnet)
            require(not any(old.version==4 and net.overlaps(old) for old in existing),"candidate private subnet occupied")
            name=prefix+"-private-"+s
            cmd("network","create","--internal","--subnet",subnet,"--label",label,name)
            networks.append(name)
            require(owned("network",name)["Internal"], "bridge must be internal")
        leaves,workers={},{}
        for s,net in zip("abc",networks):
            role="worker-"+s
            cfg=base["configs"][role]
            # Only fake key-shaped string for the actual claim-enabled shipping role. No evidence uploads.
            trial="sk-fixture-not-a-real-key-"+s
            values={role+"/config.json":json.dumps(cfg),role+"/bootstrap":tokens[s],
                    role+"/vault":base64.urlsafe_b64encode(os.urandom(32)).decode(),role+"/trial":trial}
            service,mounts=provision(role,spec,values)
            workers[s]=run(role,service["user"],mounts,service["command"][service["command"].index("--")+1:],[(net,cfg["host"])],detached=True)
            wait_ready(workers[s],role)
            leaves[s]=leaf(workers[s])
        pins={s:hashlib.sha256(ssl.PEM_cert_to_DER_cert(cert)).hexdigest() for s,cert in leaves.items()}
        base,spec=plan(pins)
        cfg=base["configs"]["gateway"]
        values={"gateway/config.json":json.dumps(cfg)}
        for s in "abc":
            values[f"gateway/{s}/bootstrap"]=tokens[s]
            values[f"gateway/{s}/leaf.pem"]=leaves[s]
        service,mounts=provision("gateway",spec,values)
        init={s:{"digest":hashlib.sha256(invites[s].encode()).hexdigest(),"expires":now+600} for s in "abc"}
        run("gateway-registry",service["user"],mounts,["python","-B","-c",INIT],data=json.dumps(init))
        links=[(net,base["configs"]["worker-"+s]["gatewayIP"]) for s,net in zip("abc",networks)]
        gateway=run("gateway",service["user"],mounts,service["command"][service["command"].index("--")+1:],links,detached=True)
        wait_ready(gateway,"gateway")
        devices={s:call("POST","/v3/invite/claim",{"code":invites[s]})["token"] for s in "abc"}
        require(len(set(devices.values()))==3,"duplicate devices")
        for s in "abc":
            call("POST","/v3/invite/claim",{"code":invites[s]},status=401)
            require(call("GET","/v2/budget",token=devices[s])["totalCents"]==110,"wrong tenant budget")
        print("PASS no default routes or published ports for four shipping roles",flush=True)
        print("PASS all three shipping claims, one-time invite enforcement and budgets",flush=True)
        job_id=str(uuid.uuid4())
        job={"id":job_id,"audio":False,"assets":[{"id":"a001","day":0,"minute":900,"durationMs":0,"kind":"photo","available":True}]}
        path="/v2/jobs/"+job_id
        call("POST","/v2/jobs",job,devices["a"])
        call("GET",path,token=devices["a"])
        for s in "bc":
            call("GET",path,token=devices[s],status=404)
        print("PASS authenticated HTTP job metadata isolation, no evidence upload",flush=True)
        for name,role in [(workers["a"],"worker-a"),(gateway,"gateway")]:
            cmd("restart","-t","2",name)
            wait_ready(name,role)
        require(leaf(workers["a"])==leaves["a"],"worker TLS changed on restart")
        call("GET",path,token=devices["a"])
        for s in "abc":
            require(call("GET","/v2/budget",token=devices[s])["totalCents"]==110,"lost budget")
            call("POST","/v3/invite/claim",{"code":invites[s]},status=401)
        for s in "bc": call("GET",path,token=devices[s],status=404)
        print("PASS shipping worker/gateway restart retains TLS, claim and tenant job state",flush=True)
    finally:
        for name in reversed(containers):
            found=docker("container","inspect",name,check=False)
            if found.returncode==0:
                owned("container",name);cmd("rm","-f",name)
        for name in reversed(volumes):
            owned("volume",name);cmd("volume","rm",name)
        for name in reversed(networks):
            owned("network",name);cmd("network","rm",name)
        require(initial==inventory(),"existing Docker inventory changed")
        print("PASS exact pre/post Docker inventory equality",flush=True)

INIT="""import json,os,sys,subprocess
from pathlib import Path
os.umask(0o077);p=Path('/tmp/synthetic-invites.json');p.write_text(json.dumps(json.load(sys.stdin)))
subprocess.run([sys.executable,'-B','-m','backend.hosted','initialize','--config','/run/role-config/config.json','--invites',str(p)],check=True)
p.unlink()
"""
CLIENT="""import json,sys,http.client
v=json.load(sys.stdin);h={'Host':'photo-curator-staging.innosage.co:8443','X-Curator-Consent':v['consent']}
if v['token']:h['Authorization']='Bearer '+v['token']
body=None
if v['body'] is not None:h['Content-Type']='application/json';body=json.dumps(v['body'])
c=http.client.HTTPConnection('127.0.0.1',8743,timeout=10)
c.request(v['method'],v['path'],body=body,headers=h)
r=c.getresponse();print(json.dumps({'status':r.status,'body':json.loads(r.read())}))
c.close()
"""
if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runtime-image",required=True)
    parser.add_argument("--allow-disposable-fixture",action="store_true")
    args=parser.parse_args()
    if not args.allow_disposable_fixture or not re.fullmatch(r"sha256:[a-f0-9]{64}",args.runtime_image):
        parser.error("explicit disposable authorization and immutable local runtime ID required")
    fixture(args.runtime_image)
