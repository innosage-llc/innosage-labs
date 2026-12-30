"""Owned model-free Docker Compose controller qualification; no provider network."""
import argparse, base64, copy, hashlib, inspect, json, os, pathlib, re, subprocess, sys, time, uuid
sys.path.insert(0,str(pathlib.Path(__file__).resolve().parents[1]))
from backend import hosted_deployment as old, docker_native_deployment as native
from backend import netpolicy_controller as ctl
from backend.verified_dns import provider_record
from datetime import datetime, timezone
from email.utils import format_datetime
from scripts import provider_dns as doh
from scripts import provider_renewal as renewal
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
operator=project+"-operator"; operator_created=False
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
    code="import os,json,secrets,time,stat\nfrom pathlib import Path\n"+inspect.getsource(hold_until_verified)+"\nhold_until_verified(Path('/run/start-gate/allow.json'),'relay-a')\nprint('APP_RELEASED',flush=True)\ntime.sleep(300)\n"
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
 os.chown(path,0,22010);os.chmod(path,mode)
print('VOLUME_LAYOUT_READY',flush=True)
time.sleep(300)
"""
    assert relay_uid==22010
    command("run","-d","--name",writer,"--label","pc398.fixture="+project,"--pull","never",
            "--network","none","--user","0:0","--group-add",str(relay_uid),"--read-only",
            "--cap-drop","ALL","--security-opt","no-new-privileges","--memory","64m",
            "--memory-swap","64m","--cpus",".25","--pids-limit","32",*mounts,APP,"python","-B","-c",wcode)
    writer_created=True
    wait(lambda:"VOLUME_LAYOUT_READY" in logs(writer))
    emit("portable named volume owner/GID/setgid configured by capless isolated fixture")
    # Unlike the setup-only writer, the renewal operator has no mount other
    # than the exact newly owned controller input. No socket or network.
    input_name=externals["policy-relay-a-input"]["name"]
    command("run","-d","--name",operator,"--label","pc398.fixture="+project,"--pull","never",
            "--network","none","--user","0:0","--read-only","--cap-drop","ALL",
            "--security-opt","no-new-privileges","--memory","64m","--memory-swap","64m",
            "--cpus",".25","--pids-limit","32","--mount",
            "type=volume,source="+input_name+",target=/inbox,volume-nocopy",
            APP,"python","-B","-c","import time; time.sleep(300)")
    operator_created=True
    oi=inspect_c(operator)
    assert owned(operator) and oi["HostConfig"]["NetworkMode"]=="none"
    assert oi["HostConfig"]["ReadonlyRootfs"] and not oi["HostConfig"]["Privileged"]
    assert oi["HostConfig"]["CapDrop"] in (["ALL"],["CAP_ALL"]) and not oi["HostConfig"]["CapAdd"]
    assert [(m["Type"],m["Name"],m["Destination"],m["RW"]) for m in oi["Mounts"]]==[("volume",input_name,"/inbox",True)]
    emit("independent capless readonly renewal writer mounts only exact owned control input")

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
    def synthetic_observation(answer,now=None,cache_age=0):
        now=int(time.time()) if now is None else now
        rows=[]
        for line in answer.splitlines():
            name, ttl_, _, kind, data_=line.split()
            rows.append({"name":name,"TTL":int(ttl_), "type":1 if kind=="A" else 5,"data":data_})
        return {"version":1,"resolver":"google","startedAt":now-1,"completedAt":now,
                "elapsedMillis":800,"httpStatus":200,"tlsVerified":True,
                "httpDate":format_datetime(datetime.fromtimestamp(now-cache_age,timezone.utc),usegmt=True),
                "httpAge":cache_age,"contentType":"application/dns-json",
                "body":json.dumps({"Status":0,"TC":False,"CD":False,"AD":False,
                    "Question":[{"name":"api.openai.com.","type":1}],"Answer":rows})}
    class FixtureTransport:
        """Adapter uses only fresh fixture namespaces; never network or host mounts."""
        def __init__(self, fail=None):
            self.fail=fail
            self.publishes=0
            self.bound=self.binding()

        def binding(self):
            # Check all actual identities/mounts in one subprocess. A restart
            # with an unchanged container ID is different because StartedAt changes.
            ai,hi,oi=json.loads(command("inspect",app,helper,operator))
            for i in (ai,hi,oi):
                assert i["State"]["Running"] and i["Config"]["Labels"]["pc398.fixture"]==project
            assert ai["HostConfig"]["NetworkMode"]=="none"
            assert hi["HostConfig"]["NetworkMode"]=="container:"+ai["Id"]
            assert [(m["Type"],m["Name"],m["Destination"],m["RW"]) for m in oi["Mounts"]]==[("volume",input_name,"/inbox",True)]
            assert [(m["Type"],m["Name"],m["RW"]) for m in hi["Mounts"]
                    if m["Destination"]=="/run/policy-input"]==[("volume",input_name,False)]
            assert oi["HostConfig"]["NetworkMode"]=="none" and oi["HostConfig"]["ReadonlyRootfs"]
            assert not oi["HostConfig"]["Privileged"] and not oi["HostConfig"]["CapAdd"]
            assert oi["HostConfig"]["CapDrop"] in (["ALL"],["CAP_ALL"])
            def instance(i): return i["Id"]+"@"+i["State"]["StartedAt"]
            guard_=get_guard(app)
            assert guard_ and guard_["service"]=="relay-a"
            # Current challenge/namespace is observed, not copied from old prepare.
            prepared_=native.prepare_request(plan,"relay-a",guard_["namespace"],
                                {"relay-a":guard_["challenge"]},prepared["observedAt"])
            return {"cohort":plan["baseline"]["environment"],"slot":"a","planSHA256":native.digest(plan),
                    "prepareSHA256":native.digest(prepared_),"namespace":guard_["namespace"],
                    "relayInstance":instance(ai),"controllerInstance":instance(hi),
                    "writerInstance":instance(oi),"inputVolume":input_name}

        def snapshot(self):
            before=self.binding()
            code="""import os,json,base64,subprocess,time
from pathlib import Path
def read(path):
    try:return Path(path).read_bytes()
    except FileNotFoundError:return None
def obj(path):
    raw=read(path)
    return json.loads(raw) if raw is not None else None
raw=read('/run/policy-input/refresh.json')
actual=json.loads(subprocess.check_output(['/usr/sbin/nft','-j','list','table','inet','photo_hosted']))
print(json.dumps({'namespace':os.stat('/proc/self/ns/net').st_ino,
 'prepared':obj('/run/policy-output/prepared.json'),
 'table':actual,'target':obj('/run/provider-target/target.json'),
 'input':base64.b64encode(raw).decode('ascii') if raw is not None else None,
 'receipt':obj('/run/policy-output/refresh.json'),'observedAt':int(time.time())}))
"""
            data=json.loads(command("exec",helper,"python","-B","-c",code))
            after=self.binding()
            if before!=after or data.pop("namespace")!=before["namespace"]:
                raise ValueError("fixture binding drift")
            data["binding"]=before
            data["prepared"]=data["prepared"]["prepared"]
            if data["input"] is not None: data["input"]=base64.b64decode(data["input"],validate=True)
            return data

        def publish(self,data,previous_hash,prepare_hash,apply_before):
            self.publishes+=1
            if self.binding()!=self.bound: raise ValueError("fixture binding drift")
            code=renewal.writer_source()
            if self.fail=="before":
                # Inject process loss immediately before the atomic replace.
                needle="os.replace("
                assert code.count(needle)==1
                code=code.replace(needle,"(os._exit(75) or os.replace)(",1)
            result=command("exec","-i",operator,"python","-B","-c",code,
                          previous_hash or "-",prepare_hash,str(apply_before),input=data,check=False)
            if result.returncode: raise RuntimeError("operator writer interrupted")
            if self.fail=="after": raise RuntimeError("operator acknowledgement lost after commit")

        def confirm(self,input_hash,deadline_monotonic):
            while time.monotonic()<deadline_monotonic:
                # No stale copy-out fallback: require fresh actual matching receipt.
                value=self.snapshot()
                if value["receipt"] and value["receipt"].get("inputSHA256")==input_hash:
                    return value
                time.sleep(.06)
            raise RuntimeError("exact controller acknowledgement not observed")

    def refresh(address="8.8.8.8",ttl=8,mutate=None,*,answer=None,cache_age=0,
                host_observation=False,previous=None,prior_receipt=None):
        now=int(time.time())
        renew_by=None
        if host_observation:
            # Synthetic verified-HTTPS-shaped evidence, never a live DNS
            # observation. Exercise the host builder with actual prior
            # controller readback and the exact native refresh protocol.
            observation=synthetic_observation(answer,now,cache_age)
            val,renew_by=doh.build_observed_refresh(plan,prepared,"a",observation,now,
                        native.encoded(previous) if previous is not None else None,prior_receipt)
        else:
            if answer is None:
                observed, expires = now, now+ttl
            else:
                address, observed, expires = provider_record(answer,now,cache_age=cache_age)
            val=native.build_refresh(plan,prepared,"a",address,observed,expires,now)
        if mutate:mutate(val)
        data=native.encoded(val)
        digest=hashlib.sha256(data).hexdigest()
        write("input","refresh.json",data)
        def read():
            record=copy_out(helper,"/run/policy-output/refresh.json","last-refresh.json")
            return record if record and record.get("inputSHA256")==digest else None
        result=wait(read,8)
        if renew_by is not None:
            assert result["observedAt"]<renew_by<val["refresh"]["target"]["expires"]
            save("latest-host-observation-receipt.json",{"observation":observation,
                        "renewBy":renew_by,"refresh":val,"controller":result})
        return val,result
    # The valid-shaped global IPv4 is a synthetic DNS-value only: neither app
    # nor helper has any external network or route; no socket/provider attempt.
    v,r=refresh(answer="api.openai.com. 24 IN A 9.9.9.9\n"
                       "api.openai.com. 21 IN A 8.8.8.8",cache_age=2,host_observation=True)
    # Raw DNS record order must not determine the selected IP; the lower
    # numeric address wins, with the whole RRset's shortest TTL minus cache age.
    assert v["refresh"]["target"]["expires"]-v["refresh"]["target"]["verifiedAt"]==19
    el=ctl.verify_readback(r["table"],base["nft"]["relay-a"])
    assert el["val"]=="8.8.8.8" and el["timeout"]==v["refresh"]["timeoutSeconds"]
    target=json.loads(command("exec",app,"python","-B","-c",
          "import json,os,stat; p='/run/provider-target/target.json'; s=os.stat(p); print(json.dumps({'record':json.load(open(p)),'uid':s.st_uid,'gid':s.st_gid,'mode':stat.S_IMODE(s.st_mode)}))"))
    assert target["record"]==v["refresh"]["target"] and target["uid"]==0 and target["gid"]==relay_uid and target["mode"]==0o640
    save("target.json",target);save("refresh-good.json",r)
    emit("actual verified timed set and atomic root:relay-group 0640 target publication")
    vx,rx=refresh(answer="api.openai.com. 20 IN CNAME terminal.example.\n"
                         "terminal.example. 28 IN A 8.8.4.4\n"
                         "terminal.example. 25 IN A 8.8.8.8",
                  cache_age=1,host_observation=True,previous=v,prior_receipt=r)
    retained=ctl.verify_readback(rx["table"],base["nft"]["relay-a"])
    assert retained["val"]=="8.8.8.8"
    assert vx["refresh"]["target"]["expires"]-vx["refresh"]["target"]["verifiedAt"]==19
    assert retained["timeout"]==vx["refresh"]["timeoutSeconds"]
    emit("multi-A RRset renewal retains prior observed authorized IP and uses shortest chain TTL")
    v2,r2=refresh(answer="api.openai.com. 24 IN A 9.9.9.9\n"
                         "api.openai.com. 26 IN A 8.8.4.4",
                  host_observation=True,previous=vx,prior_receipt=rx)
    assert ctl.verify_readback(r2["table"],base["nft"]["relay-a"])["val"]=="8.8.4.4"
    emit("actual renewed exact replacement address/lease")
    # Exercise coordinator with the actual prior live table, receipt/input,
    # and atomic inbox writer. The injected failure is local and synthetic.
    def fresh_observation(answer,transport):
        prior=transport.snapshot()["target"]
        if prior is not None:
            # Timestamps are integer observation-start seconds; use an actually
            # newer sample rather than restamping an earlier observation.
            wait(lambda:int(time.time())-1>prior["verifiedAt"],seconds=4)
        return synthetic_observation(answer)
    normal=FixtureTransport()
    coordinator_binding=normal.bound
    result=renewal.renew_once(plan,prepared,"a",fresh_observation(
        "api.openai.com. 35 IN A 8.8.4.4\napi.openai.com. 33 IN A 1.1.1.1",normal),
        coordinator_binding,normal)
    assert result["state"]=="verified" and result["transferAcknowledged"] and normal.publishes==1
    actual=normal.snapshot()
    assert actual["target"]["ipv4"]=="8.8.4.4" and renewal.sha(actual["input"])==result["inputSHA256"]
    save("coordinator-normal.json",result)
    emit("coordinator confirms exact actual input, retained IP, kernel table and target")
    lost=FixtureTransport(fail="after")
    lost_result=renewal.renew_once(plan,prepared,"a",fresh_observation(
        "api.openai.com. 22 IN A 1.1.1.1\napi.openai.com. 24 IN A 9.9.9.9",lost),
        coordinator_binding,lost)
    assert lost_result["state"]=="verified" and not lost_result["transferAcknowledged"] and lost.publishes==1
    before_interruption=lost.snapshot()
    assert before_interruption["target"]["ipv4"]=="1.1.1.1"
    save("coordinator-lost-after-commit.json",lost_result)
    emit("lost writer ACK after real atomic commit confirmed once, no replay")
    interrupted=FixtureTransport(fail="before")
    try:
        renewal.renew_once(plan,prepared,"a",fresh_observation(
            "api.openai.com. 60 IN A 9.9.9.9",interrupted),coordinator_binding,interrupted)
    except renewal.RenewalUnconfirmed as exc:
        assert interrupted.publishes==1
        save("coordinator-interrupted-before-commit.json",{"state":"unconfirmed","inputSHA256":exc.input_sha256})
    else:
        raise AssertionError("precommit interruption must not be reported successful")
    no_extension=interrupted.snapshot()
    assert no_extension["input"]==before_interruption["input"]
    assert no_extension["target"]==before_interruption["target"]
    assert no_extension["receipt"]==before_interruption["receipt"]
    emit("writer interrupted before replace leaves previous exact lease only, no replay")
    time.sleep(max(0,lost_result["expires"]-time.time())+1)
    assert ctl.verify_readback(interrupted.snapshot()["table"],base["nft"]["relay-a"]) is None
    emit("prior independently verified lease expires after missing atomic publication")
    v3,r3=refresh("8.8.8.8",mutate=lambda x:x.update(namespace=x["namespace"]+1))
    assert r3["state"]=="held"
    current=json.loads(command("exec",helper,"/usr/sbin/nft","-j","list","table","inet","photo_hosted"))
    assert ctl.verify_readback(current,base["nft"]["relay-a"]) is None
    emit("wrong namespace refresh clears only exact provider set")
    v4,r4=refresh(answer="api.openai.com. 8 IN A 8.8.4.4\n"
                         "api.openai.com. 10 IN A 9.9.9.9",cache_age=2)
    assert v4["refresh"]["target"]["expires"]-v4["refresh"]["target"]["verifiedAt"]==6
    # A valid selected member cannot conceal an ineligible member. The
    # operator emits no new refresh and the existing lease is not extended.
    prior_input=(out/"last-refresh.json").read_bytes()
    try:
        refresh(answer="api.openai.com. 60 IN A 8.8.4.4\n"
                       "api.openai.com. 60 IN A 10.0.0.1",host_observation=True)
    except ValueError:
        pass
    else:
        raise AssertionError("ineligible RRset must not publish a renewal")
    assert (out/"last-refresh.json").read_bytes()==prior_input
    emit("ineligible RRset cannot extend existing verified lease")
    assert ctl.verify_readback(r4["table"],base["nft"]["relay-a"])
    time.sleep(v4["refresh"]["timeoutSeconds"]+1)
    current=json.loads(command("exec",helper,"/usr/sbin/nft","-j","list","table","inet","photo_hosted"))
    assert ctl.verify_readback(current,base["nft"]["relay-a"]) is None
    emit("kernel timed provider set expires independently without controller refresh")
    # Stop existing helper before recreating target. Old marker remains;
    # freshly logged challenge must hold until a new verified prepare.
    command("stop","--time","1",operator)
    compose_cmd("stop","netpolicy-relay-a"); compose_cmd("restart","relay-a")
    fresh=wait(lambda: (g if (g:=get_guard(app)) and g["challenge"]!=guard["challenge"] else None))
    assert fresh["challenge"]!=guard["challenge"]
    prepared2=native.prepare_request(plan,"relay-a",fresh["namespace"],{"relay-a":fresh["challenge"]},int(time.time()))
    write("input","prepare.json",native.encoded(prepared2))
    # With the old coordinator writer stopped, clear only this owned fixture's
    # stale inbox, acknowledgement and target before admitting a new controller.
    command("exec",writer,"python","-B","-c",
            "from pathlib import Path; Path('/input/refresh.json').unlink(missing_ok=True); Path('/output/refresh.json').unlink(missing_ok=True); Path('/target/target.json').unlink(missing_ok=True)")
    compose_cmd("up","-d","--no-build","--pull","never","--force-recreate","netpolicy-relay-a")
    helper=cid("netpolicy-relay-a"); assert owned(helper)
    newer=wait(lambda: (x if (x:=copy_out(helper,"/run/policy-output/prepared.json","prepared-restart.json")) and x["prepared"]==prepared2 else None))
    assert ctl.verify_readback(newer["table"],base["nft"]["relay-a"]) is None
    # Count only previous release line until fresh marker.
    assert logs(app).count("APP_RELEASED")==1
    write("gate","allow.json",native.encoded(fresh),"0440")
    wait(lambda:logs(app).count("APP_RELEASED")==2)
    emit("restart requires fresh namespace challenge and empty verified policy before new marker")
    command("start",operator)
    # The same relay container ID now has a new StartedAt and challenge.
    old_relay_instance=coordinator_binding["relayInstance"]
    restart_transport=FixtureTransport()
    assert restart_transport.bound["relayInstance"].split("@")[0]==old_relay_instance.split("@")[0]
    assert restart_transport.bound["relayInstance"]!=old_relay_instance
    try:
        renewal.renew_once(plan,prepared,"a",synthetic_observation(
            "api.openai.com. 40 IN A 9.9.9.9"),coordinator_binding,restart_transport)
    except ValueError:
        assert restart_transport.publishes==0
    else:
        raise AssertionError("same-ID restart must reject stale binding before publication")
    emit("same-ID restarted relay rejects stale generation before publication")
    # Fresh fixture reprepare starts with a verified empty inbox, target and
    # receipt. No stale prior identity or lease is passed to a new generation.
    clean=restart_transport.snapshot()
    assert clean["input"] is None and clean["receipt"] is None and clean["target"] is None
    prepared=prepared2
    fresh_transport=FixtureTransport()
    fresh_result=renewal.renew_once(plan,prepared,"a",synthetic_observation(
        "api.openai.com. 40 IN A 9.9.9.9"),fresh_transport.bound,fresh_transport)
    assert fresh_result["state"]=="verified" and fresh_transport.publishes==1
    save("coordinator-fresh-reprepare.json",fresh_result)
    emit("fresh reprepare and exact new generation independently confirm renewal")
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
        if operator_created and owned(operator):
            command("rm","-f",operator,check=False)
        if writer_created and owned(writer):
            command("rm","-f",writer,check=False)
        for v in owned_volumes:
            if command("volume","inspect","--format",'{{index .Labels "pc398.fixture"}}',v).decode().strip()==project:
                command("volume","rm",v,check=False)
    finally:
        after=snap();save("after.json",after);save("events.json",events)
        assert baseline==after, "existing resource inventory mismatch; stop"
        print("PASS exact pre/post existing resource inventories",len(events),flush=True)
