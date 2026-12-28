"""Owned model-free Docker Compose controller qualification; no provider network."""
import argparse, copy, hashlib, inspect, json, os, pathlib, re, subprocess, sys, time, uuid
sys.path.insert(0,str(pathlib.Path(__file__).resolve().parents[1]))
from backend import hosted_deployment as old, docker_native_deployment as native
from backend import netpolicy_controller as ctl
from backend.hosted_deploy_runtime import hold_until_verified

parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument("--allow-disposable-fixture", action="store_true")
parser.add_argument("--policy-image", required=True)
parser.add_argument("--out", required=True, type=pathlib.Path)
args=parser.parse_args()
if not args.allow_disposable_fixture:
    parser.error("explicit local disposable fixture authorization required")
if not re.fullmatch(r"sha256:[a-f0-9]{64}",args.policy_image):
    parser.error("existing immutable local policy image required")
home=args.out
if home.is_symlink() or not home.is_dir() or not home.is_absolute() or home.stat().st_mode & 0o077:
    parser.error("existing owner-private output directory required")
os.umask(0o077)
project="pc398ctl-"+uuid.uuid4().hex[:10]
out=home/project; out.mkdir(mode=0o700)
APP="python@sha256:bf88c40985006a79ca25458159a4da1dffc457f9ae234e948b2d6df56ca5ebd2"
HELP=HELP_ID=args.policy_image
owned_volumes=[]; writer=project+"-writer"; writer_created=False; compose=None
events=[]
def command(*args,input=None,check=True,timeout=20):
    p=subprocess.run(["docker",*args],input=input,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=timeout)
    if check and p.returncode:
        raise RuntimeError("docker command failed "+args[0]+": "+p.stderr.decode(errors="replace")[:500])
    return p.stdout if check else p
def emit(name):
    events.append(name); print("PASS",name,flush=True)
def save(name,value):
    (out/name).write_text(json.dumps(value,indent=2,sort_keys=True)+"\n")
def snap():
    return {"containers": sorted(command("ps","-aq","--no-trunc").decode().splitlines()),
            "networks": sorted(command("network","ls","-q","--no-trunc").decode().splitlines()),
            "volumes": sorted(command("volume","ls","-q").decode().splitlines())}
def owned(container):
    return command("inspect","--format",'{{index .Config.Labels "pc398.fixture"}}',container).decode().strip()==project
def inspect_c(container):
    return json.loads(command("inspect",container))[0]
def wait(fn,seconds=10):
    end=time.monotonic()+seconds; last=None
    while time.monotonic()<end:
        try:
            last=fn()
            if last:return last
        except (RuntimeError,ValueError,KeyError,IndexError): pass
        time.sleep(.08)
    raise RuntimeError("condition not observed in time")
def compose_cmd(*a,check=True):
    return command("compose","-f",str(compose),"-p",project,*a,check=check,timeout=40)
def cid(label):
    return compose_cmd("ps","-aq",label).decode().strip()
def copy_out(container,src,dest):
    # All copied bytes are source-controller synthetic readbacks only.
    target=out/dest
    p=command("cp",container+":"+src,str(target),check=False)
    return json.loads(target.read_text()) if p.returncode==0 and target.exists() else None
def write(volume,path,data,mode="0600"):
    script="""import os,sys,tempfile
from pathlib import Path
base=Path('/'+sys.argv[1]); p=base/sys.argv[2]
fd,name=tempfile.mkstemp(dir=base,prefix='.fixture-')
with os.fdopen(fd,'wb') as f:
 os.fchmod(f.fileno(),int(sys.argv[3],8)); f.write(sys.stdin.buffer.read()); f.flush(); os.fsync(f.fileno())
os.replace(name,p)
"""
    command("exec","-i",writer,"python","-B","-c",script,volume,path,mode,input=data)
def logs(container):
    r=command("logs",container,check=False)
    return (r.stdout+r.stderr).decode(errors="replace")
def get_guard(container):
    for line in reversed(logs(container).splitlines()):
        try:
            row=json.loads(line)
            if set(row)=={"service","challenge","namespace"}: return row
        except Exception: pass
    return None

baseline=snap();save("before.json",baseline)
try:
    assert command("image","inspect",HELP,"--format","{{.Id}} {{.Architecture}}").decode().strip()==HELP_ID+" arm64"
    expected_app=command("image","inspect",APP,"--format","{{.Id}} {{.Architecture}}").decode().strip()
    assert expected_app.endswith(" arm64")
    appid=expected_app.split()[0]
    base=old.build_plan("synthetic",appid,old.AUTHORITY,"8.8.8.8",{s:s*64 for s in "abc"},int(time.time()),int(time.time())+600)
    plan=native.build_plan(base,HELP_ID,storage_mode="named-volumes-v1",ingress_mode=native.CONNECTOR)
    native.validate(plan)
    save("plan.json",plan)
    service=copy.deepcopy(plan["compose"]["services"]["relay-a"])
    relay_uid=int(service["user"].split(":")[0])
    # Verification-only transport: no external bridge or default route.
    service.pop("networks"); service.pop("sysctls"); service["network_mode"]="none"
    service["image"]=APP; service["labels"]={"pc398.fixture":project}
    code="import os,json,secrets,time,stat\nfrom pathlib import Path\n"+inspect.getsource(hold_until_verified)+"\nhold_until_verified(Path('/run/start-gate/allow.json'),'relay-a')\nprint('APP_RELEASED',flush=True)\ntime.sleep(120)\n"
    service["command"]=["python","-B","-c",code]
    service["mem_limit"]="96m"; service["memswap_limit"]="96m"; service["cpus"]=0.25; service["pids_limit"]=32
    control=copy.deepcopy(plan["compose"]["services"]["netpolicy-relay-a"])
    control["image"]=HELP; control["labels"]={"pc398.fixture":project}
    control["memswap_limit"]="128m"
    labels={m["source"] for s in (service,control) for m in s["volumes"]}
    externals={}
    mounts=[]
    short={"policy-plan":"plan","policy-relay-a-input":"input","policy-relay-a-output":"output",
           "relay-a-target":"target","gate-relay-a":"gate"}
    assert labels==set(short)
    for name in sorted(labels):
        full=project+"-"+name
        assert full not in baseline["volumes"]
        command("volume","create","--label","pc398.fixture="+project,full)
        owned_volumes.append(full)
        externals[name]={"external":True,"name":full}
        mounts+=["--mount","type=volume,source="+full+",target=/"+short[name]+",volume-nocopy"]
    comp={"name":project,"services":{"relay-a":service,"netpolicy-relay-a":control},"volumes":externals}
    compose=out/"compose.json";save("compose.json",comp)
    compose_cmd("config","--quiet")
    # No elevated CAP for volume provisioning: root owns fresh Docker volume;
    # secondary exact relay group permits chgrp to that group only.
    wcode="""import os,time,stat
for path in ('/plan','/input','/output'):
 os.chmod(path,0o700)
for path,mode in (('/target',0o2750),('/gate',0o2750)):
 os.chown(path,0,21010);os.chmod(path,mode)
print('VOLUME_LAYOUT_READY',flush=True)
time.sleep(120)
"""
    assert relay_uid==21010
    command("run","-d","--name",writer,"--label","pc398.fixture="+project,"--pull","never",
            "--network","none","--user","0:0","--group-add",str(relay_uid),"--read-only",
            "--cap-drop","ALL","--security-opt","no-new-privileges","--memory","64m",
            "--memory-swap","64m","--cpus",".25","--pids-limit","32",*mounts,APP,"python","-B","-c",wcode)
    writer_created=True
    wait(lambda:"VOLUME_LAYOUT_READY" in logs(writer))
    emit("portable named volume owner/GID/setgid configured by capless isolated fixture")
    write("plan","plan.json",native.encoded(plan),"0400")
    compose_cmd("up","-d","--no-build","--pull","never","relay-a")
    app=cid("relay-a");assert app and owned(app)
    guard=wait(lambda:get_guard(app)); save("guard.json",guard)
    assert "APP_RELEASED" not in logs(app)
    prepared=native.prepare_request(plan,"relay-a",guard["namespace"],{"relay-a":guard["challenge"]},int(time.time()))
    write("input","prepare.json",native.encoded(prepared))
    compose_cmd("up","-d","--no-build","--pull","never","netpolicy-relay-a")
    helper=cid("netpolicy-relay-a"); assert helper and owned(helper)
    proof=wait(lambda:copy_out(helper,"/run/policy-output/prepared.json","prepared.json"))
    assert proof["prepared"]==prepared and ctl.verify_readback(proof["table"],base["nft"]["relay-a"]) is None
    hi,ai=inspect_c(helper),inspect_c(app)
    assert hi["HostConfig"]["NetworkMode"]=="container:"+ai["Id"]
    assert hi["HostConfig"]["CapAdd"]==["CAP_NET_ADMIN"] or hi["HostConfig"]["CapAdd"]==["NET_ADMIN"]
    assert hi["HostConfig"]["CapDrop"] in (["ALL"],["CAP_ALL"])
    assert not hi["HostConfig"]["Privileged"] and not ai["HostConfig"]["Privileged"]
    assert hi["HostConfig"]["PidMode"]!="host" and ai["HostConfig"]["NetworkMode"]=="none" and hi["Config"]["User"]=="0:0"
    save("identity.json",{"helperImage":hi["Image"],"appImage":ai["Image"],"helperNetworkMode":hi["HostConfig"]["NetworkMode"],
                          "appNetworkMode":ai["HostConfig"]["NetworkMode"],"helperCapAdd":hi["HostConfig"]["CapAdd"],
                          "helperCapDrop":hi["HostConfig"]["CapDrop"],"namespace":guard["namespace"]})
    emit("actual Compose sidecar exact shared owned netns installed/read back complete policy, provider empty")
    assert "APP_RELEASED" not in logs(app)
    write("gate","allow.json",native.encoded(guard),"0440")
    wait(lambda:"APP_RELEASED" in logs(app))
    emit("independent readback before exact guard marker opened")
    def refresh(address="8.8.8.8",ttl=8,mutate=None):
        now=int(time.time())
        val=native.build_refresh(plan,prepared,"a",address,now,now+ttl,now)
        if mutate:mutate(val)
        data=native.encoded(val)
        digest=hashlib.sha256(data).hexdigest()
        write("input","refresh.json",data)
        def read():
            record=copy_out(helper,"/run/policy-output/refresh.json","last-refresh.json")
            return record if record and record.get("inputSHA256")==digest else None
        result=wait(read,8)
        return val,result
    # The valid-shaped global IPv4 is a synthetic DNS-value only: neither app
    # nor helper has any external network or route; no socket/provider attempt.
    v,r=refresh()
    el=ctl.verify_readback(r["table"],base["nft"]["relay-a"])
    assert el["val"]=="8.8.8.8" and el["timeout"]==v["refresh"]["timeoutSeconds"]
    target=json.loads(command("exec",app,"python","-B","-c",
          "import json,os,stat; p='/run/provider-target/target.json'; s=os.stat(p); print(json.dumps({'record':json.load(open(p)),'uid':s.st_uid,'gid':s.st_gid,'mode':stat.S_IMODE(s.st_mode)}))"))
    assert target["record"]==v["refresh"]["target"] and target["uid"]==0 and target["gid"]==relay_uid and target["mode"]==0o640
    save("target.json",target);save("refresh-good.json",r)
    emit("actual verified timed set and atomic root:relay-group 0640 target publication")
    v2,r2=refresh("8.8.4.4",ttl=9)
    assert ctl.verify_readback(r2["table"],base["nft"]["relay-a"])["val"]=="8.8.4.4"
    emit("actual renewed exact replacement address/lease")
    v3,r3=refresh("8.8.8.8",mutate=lambda x:x.update(namespace=x["namespace"]+1))
    assert r3["state"]=="held"
    current=json.loads(command("exec",helper,"/usr/sbin/nft","-j","list","table","inet","photo_hosted"))
    assert ctl.verify_readback(current,base["nft"]["relay-a"]) is None
    emit("wrong namespace refresh clears only exact provider set")
    v4,r4=refresh("8.8.4.4",ttl=6)
    assert ctl.verify_readback(r4["table"],base["nft"]["relay-a"])
    time.sleep(v4["refresh"]["timeoutSeconds"]+1)
    current=json.loads(command("exec",helper,"/usr/sbin/nft","-j","list","table","inet","photo_hosted"))
    assert ctl.verify_readback(current,base["nft"]["relay-a"]) is None
    emit("kernel timed provider set expires independently without controller refresh")
    # Stop existing helper before recreating target. Old marker remains;
    # freshly logged challenge must hold until a new verified prepare.
    compose_cmd("stop","netpolicy-relay-a"); compose_cmd("restart","relay-a")
    fresh=wait(lambda: (g if (g:=get_guard(app)) and g["challenge"]!=guard["challenge"] else None))
    assert fresh["challenge"]!=guard["challenge"]
    prepared2=native.prepare_request(plan,"relay-a",fresh["namespace"],{"relay-a":fresh["challenge"]},int(time.time()))
    write("input","prepare.json",native.encoded(prepared2))
    # Clear prior inbox using fixture-only writer, not shared app state.
    command("exec",writer,"python","-B","-c","from pathlib import Path; Path('/input/refresh.json').unlink(missing_ok=True)")
    compose_cmd("up","-d","--no-build","--pull","never","--force-recreate","netpolicy-relay-a")
    helper=cid("netpolicy-relay-a"); assert owned(helper)
    newer=wait(lambda: (x if (x:=copy_out(helper,"/run/policy-output/prepared.json","prepared-restart.json")) and x["prepared"]==prepared2 else None))
    assert ctl.verify_readback(newer["table"],base["nft"]["relay-a"]) is None
    # Count only previous release line until fresh marker.
    assert logs(app).count("APP_RELEASED")==1
    write("gate","allow.json",native.encoded(fresh),"0440")
    wait(lambda:logs(app).count("APP_RELEASED")==2)
    emit("restart requires fresh namespace challenge and empty verified policy before new marker")
finally:
    try:
        if compose and compose.exists():
            # Diagnostic read-only of exact owned test namespace before cleanup.
            c=cid("relay-a")
            if c and owned(c) and inspect_c(c)["State"]["Running"]:
                result=command("run","--rm","--name",project+"-diagnostic","--label","pc398.fixture="+project,"--pull","never","--network","container:"+c,
                     "--cap-drop","ALL","--cap-add","NET_ADMIN","--security-opt","no-new-privileges",
                     "--read-only","--memory","64m","--cpus",".25","--pids-limit","32",
                     "--memory-swap","64m",HELP,"/usr/sbin/nft","-j","list","table","inet","photo_hosted",check=False)
                (out/"diagnostic-policy.json").write_bytes(result.stdout)
            for label in ("netpolicy-relay-a","relay-a"):
                c=cid(label)
                if c and owned(c):
                    (out/(label+"-final.log")).write_text(logs(c))
                    save(label+"-final-status.json", {"status":inspect_c(c)["State"]["Status"], "exit":inspect_c(c)["State"]["ExitCode"]})
                    command("rm","-f",c,check=False)
        if writer_created and owned(writer):
            command("rm","-f",writer,check=False)
        for v in owned_volumes:
            if command("volume","inspect","--format",'{{index .Labels "pc398.fixture"}}',v).decode().strip()==project:
                command("volume","rm",v,check=False)
    finally:
        after=snap();save("after.json",after);save("events.json",events)
        assert baseline==after, "existing resource inventory mismatch; stop"
        print("PASS exact pre/post existing resource inventories",len(events),flush=True)
