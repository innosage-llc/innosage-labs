#!/usr/bin/env python3
"""Private dedicated connector host-loopback-only Docker Desktop qualification."""
import argparse,hashlib,json,os,pathlib,re,secrets,select,socket,stat,subprocess,sys,time
SOURCE = pathlib.Path(__file__).resolve().parents[1]
BASE = "python@sha256:bf88c40985006a79ca25458159a4da1dffc457f9ae234e948b2d6df56ca5ebd2"
p = argparse.ArgumentParser(description=__doc__)
p.add_argument("--allow-disposable-fixture", action="store_true",
               help="Explicitly authorize temporary controlled Desktop host-loopback fixture resources")
p.add_argument("--helper", required=True, help="Existing reviewed immutable local nft helper image config ID")
p.add_argument("--output-dir", required=True, type=pathlib.Path,
               help="Already-existing owner-private evidence directory (mode 0700 or stricter)")
args = p.parse_args()
if not args.allow_disposable_fixture:
    p.error("--allow-disposable-fixture required")
if not re.fullmatch(r"sha256:[a-f0-9]{64}",args.helper):
    p.error("exact immutable local helper image config ID required")
try:
    info = args.output_dir.lstat()
except OSError:
    p.error("output directory must already exist")
if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
    p.error("output directory must be owner-private and not a symlink")
ROOT = args.output_dir.resolve()
sys.path.insert(0,str(SOURCE))
from backend.hosted_deployment import build_plan,AUTHORITY
from backend import docker_native_deployment as native_mode
os.umask(0o077)
name="pc398connector-"+secrets.token_hex(5)
out=ROOT/name;out.mkdir(mode=0o700)
owned={"container":[],"network":[],"volume":[]};checks=[]
def docker(*a,input=None,timeout=40):
    c=subprocess.run(["docker",*map(str,a)],input=input,text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=timeout)
    if c.returncode:
        (out/"last-error.log").write_text(c.stderr[:2000])
        raise RuntimeError("Docker "+str(a[0])+" failed")
    return c.stdout.strip()
def inspect(k,id):return json.loads(docker(k,"inspect",id))[0]
def inventory():
    return {k:sorted(docker(*a).splitlines()) for k,a in {"container":["container","ls","-aq","--no-trunc"],
      "network":["network","ls","-q","--no-trunc"],"volume":["volume","ls","-q"]}.items()}
def record(n,x):(out/n).write_text(json.dumps(x,indent=2,sort_keys=True)+"\n")
def expect(ok,n):
    checks.append({"check":n,"pass":bool(ok)});record("checks.json",checks)
    if not ok:raise RuntimeError(n)
def start(n,img,flags,program):
    id=docker("run","-d","--pull","never","--name",name+"-"+n,"--label","pc398.qualification="+name,*flags,img,"python","-Bu","-c",program)
    owned["container"].append(id);return id
def volume(n):
    v=name+"-"+n;docker("volume","create","--label","pc398.qualification="+name,v);owned["volume"].append(v);return v
def execpy(container,code,*a):return docker("exec","-i",container,"python","-B","-",*a,input=code)
def nft(container,*a,input=None):return docker("exec","-i",container,"nft",*a,input=input)
def wait(fn,n):
    end=time.monotonic()+15
    while time.monotonic()<end:
        x=fn()
        if x:return x
        time.sleep(.2)
    raise RuntimeError("timeout: "+n)
def challenge(c,label):
    for raw in reversed(docker("logs",c).splitlines()):
        try:d=json.loads(raw)
        except ValueError:continue
        if isinstance(d,dict) and set(d)=={"service","challenge","namespace"} and d["service"]==label:return d
runtime=(SOURCE/"backend/hosted_deploy_runtime.py").read_text().rsplit('if __name__ == "__main__":',1)[0]
def guard(label,body):return runtime+f"\nhold_until_verified(Path('/run/start-gate/allow.json'),{label!r})\n"+body
common=["--read-only","--cap-drop","ALL","--security-opt","no-new-privileges","--pids-limit","48","--memory","128m","--memory-swap","128m","--cpus",".25"]
def app_mount(v):return ["--mount",f"type=volume,src={v},dst=/run/start-gate,readonly"]
identity="""
import os,json
s=dict(x.split(":",1) for x in open("/proc/self/status") if ":" in x)
print(json.dumps({"uid":os.getuid(),"net":os.stat("/proc/self/ns/net").st_ino,"pid":os.stat("/proc/self/ns/pid").st_ino,
  "cap":int(s["CapEff"].strip(),16),"prm":int(s["CapPrm"].strip(),16),"bnd":int(s["CapBnd"].strip(),16),"nnp":s["NoNewPrivs"].strip()}))
"""
def run():
    for img in (BASE,args.helper):
        row=inspect("image",img);expect(row["Architecture"]=="arm64" and row["Os"]=="linux" and row["Id"]==(BASE.partition("@")[2] if img==BASE else args.helper),"exact pinned arm64 image")
    # Only host-inlet is external-capable, dedicated to a host-loopback publisher.
    # Every other network is internal. No connection to an internet target.
    for network,subnet,internal in (("ingress","172.29.1",True),("host-inlet","172.29.2",False),("private-b","172.29.11",True)):
        flags=["--internal"] if internal else []
        id=docker("network","create",*flags,"--driver","bridge","--subnet",subnet+".0/24",
                  "--gateway",subnet+".1","--label","pc398.qualification="+name,name+"-"+network)
        owned["network"].append(id)
        row=inspect("network",id)
        expect(row["Internal"] is internal and row["EnableIPv6"] is False,network+" exact scope")
    g,a,c=volume("gateway"),volume("adapter"),volume("connector")
    echo="""
with socket.socket() as srv:
    srv.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1)
    srv.bind(("127.0.0.1",8743));srv.listen()
    print("READY",flush=True)
    while True:
        c,_=srv.accept()
        with c:
            c.settimeout(2)
            try:c.sendall(c.recv(64))
            except OSError:pass
"""
    gateway=start("gateway",BASE,common+["--user","21020:21020","--network","name="+name+"-ingress,ip=172.29.1.2",
        "--sysctl","net.ipv6.conf.all.disable_ipv6=1",*app_mount(g)],guard("gateway",echo))
    adapter=start("ingress-adapter",BASE,common+["--user","21021:21021","--network","container:"+gateway,*app_mount(a)],
        guard("ingress-adapter","\nwith FixedRelay('172.29.1.2',8744,'172.29.1.3','127.0.0.1',8743) as srv:\n print('READY',flush=True);srv.serve_forever()\n"))
    with socket.socket(socket.AF_INET,socket.SOCK_STREAM) as reserve:
        reserve.bind(("127.0.0.1",0));port=reserve.getsockname()[1]
    connector_program="\nwith FixedRelay('172.29.2.2',8745,'172.29.2.1','172.29.1.2',8744) as srv:\n print('READY',flush=True);srv.serve_forever()\n"
    connector=start("connector",BASE,common+["--user","21022:21022","--network","name="+name+"-host-inlet,ip=172.29.2.2,gw-priority=1",
        "--network","name="+name+"-ingress,ip=172.29.1.3","--sysctl","net.ipv6.conf.all.disable_ipv6=1",
        "--publish",f"127.0.0.1:{port}:8745",*app_mount(c)],guard("connector",connector_program))
    helper_flags=["--read-only","--cap-drop","ALL","--cap-add","NET_ADMIN","--security-opt","no-new-privileges",
         "--pids-limit","32","--memory","64m","--memory-swap","64m","--cpus",".25","--user","0:0"]
    gw_helper=start("gateway-helper",args.helper,helper_flags+["--network","container:"+gateway,
         "--mount",f"type=volume,src={g},dst=/run/gateway","--mount",f"type=volume,src={a},dst=/run/adapter"],"import time;time.sleep(180)")
    cn_helper=start("connector-helper",args.helper,helper_flags+["--network","container:"+connector,
         "--mount",f"type=volume,src={c},dst=/run/connector"],"import time;time.sleep(180)")
    ident={label:json.loads(execpy(container,identity)) for label,container in
        (("gateway",gateway),("adapter",adapter),("connector",connector),("gateway_helper",gw_helper),("connector_helper",cn_helper))}
    record("identities.json",ident)
    expect(ident["gateway"]["net"]==ident["adapter"]["net"]==ident["gateway_helper"]["net"] and
           ident["connector"]["net"]==ident["connector_helper"]["net"] and ident["connector"]["net"]!=ident["gateway"]["net"],"exact isolated namespaces")
    expect(len({x["pid"] for x in ident.values()})==5,"separate PID namespaces")
    for label,row in ident.items():
        cap=4096 if label.endswith("_helper") else 0
        expect(row["cap"]==row["prm"]==row["bnd"]==cap and row["nnp"]=="1" and (row["uid"]==0)==label.endswith("_helper"),
               label+" exact capabilities and UID")
    published=inspect("container",connector)
    requested=published["HostConfig"]["PortBindings"];actual=published["NetworkSettings"]["Ports"]
    record("publication.json",{"requested":requested,"actual":actual})
    expect(set(requested)==set(actual)=={"8745/tcp"} and isinstance(actual["8745/tcp"],list) and len(actual["8745/tcp"])==1 and
           actual["8745/tcp"][0]=={"HostIp":"127.0.0.1","HostPort":str(port)},"exact actual host-loopback-only publisher")
    for container in (gateway,adapter,gw_helper,cn_helper):
        expect(not inspect("container",container)["HostConfig"]["PortBindings"],"no other published ports")
    # Apply exact default-drop generated policies before release; no external
    # attempt even if publication/source validation later fails.
    now=int(time.time())
    baseline=build_plan("synthetic",BASE,AUTHORITY,"1.1.1.1",dict(a="a"*64,b="b"*64,c="c"*64),now,now+60)
    generated=native_mode.build_plan(baseline,args.helper,storage_mode="named-volumes-v1",
                                     ingress_mode=native_mode.CONNECTOR)
    native_mode.validate(generated)
    gw_rules=generated["namespacePolicies"]["gateway"]
    cn_rules=generated["namespacePolicies"]["ingress-connector"]
    record("generated-policy-source.json",{"planSHA256":native_mode.digest(generated),
            "gatewaySHA256":hashlib.sha256(gw_rules.encode()).hexdigest(),
            "connectorSHA256":hashlib.sha256(cn_rules.encode()).hexdigest()})
    def verify_policy(helper,label,source,apply=True):
        if apply:nft(helper,"-f","-",input=source)
        doc=json.loads(nft(helper,"-j","-n","list","table","inet","photo_hosted"))
        record(label+"-nft.json",doc)
        chains=[x["chain"] for x in doc["nftables"] if "chain" in x]
        expect(len(chains)==3 and {x["name"] for x in chains}=={"input","output","forward"} and
               all(x["policy"]=="drop" and x["prio"]==-100 and x["hook"]==x["name"] for x in chains),label+" exact terminal policy")
        expected=[];chain=None
        state=lambda op,right:{"match":{"left":{"ct":{"key":"state"}},"op":op,"right":right}}
        match=lambda protocol,field,right:{"match":{"left":{"payload":{"field":field,"protocol":protocol}},"op":"==","right":right}}
        for line in source.splitlines():
            line=line.strip()
            if line.startswith("chain "):chain=line.split()[1]
            elif line=="ct state invalid drop":expected.append((chain,[state("in",1),{"drop":None}]))
            elif line.startswith("ip "):
                m=re.fullmatch(r"ip (saddr|daddr) (\S+) tcp (dport|sport) (\d+) ct state (\{ new, established \}|established) accept",line)
                if m is None:raise RuntimeError("unexpected source rule")
                direction,address,portdir,p,ct=m.groups()
                right={"set":[2,8]} if ct.startswith("{") else 2
                expected.append((chain,[match("ip",direction,address),match("tcp",portdir,int(p)),
                    state("==" if isinstance(right,dict) else "in",right),{"accept":None}]))
        actual=[(x["rule"]["chain"],x["rule"]["expr"]) for x in doc["nftables"] if "rule" in x]
        expect(actual==expected,label+" exact ordered rule readback")
    verify_policy(gw_helper,"gateway",gw_rules);verify_policy(cn_helper,"connector",cn_rules)
    observer="""table inet pc398_observe {
 set source4 {
  type ipv4_addr; flags dynamic,timeout; timeout 30s; size 4;
 }
 chain observe {
  type filter hook input priority -101; policy accept;
  tcp dport 8745 add @source4 { ip saddr timeout 30s } counter
 }
}"""
    nft(cn_helper,"-f","-",input=observer)
    # All guards are still HOLD. Induce only our own local publisher's SYN;
    # record the source seen before any listening service is released.
    expect(all("READY" not in docker("logs",x) for x in (gateway,adapter,connector)),"all apps held before source qualification")
    pre_response=False
    try:
        with socket.create_connection(("127.0.0.1",port),timeout=2) as s:
            s.settimeout(1)
            pre_response=bool(s.recv(64))
    except OSError:pass
    doc=json.loads(nft(cn_helper,"-j","-n","list","table","inet","pc398_observe"));record("pre-release-source-observer.json",doc)
    sets=[x["set"] for x in doc["nftables"] if "set" in x and x["set"]["name"]=="source4"]
    source=[entry["elem"]["val"] for entry in (sets[0].get("elem",[]) if sets else [])]
    record("pre-release-source.json",{"expected":"172.29.2.1","observed":source,"response":pre_response})
    expect(source==["172.29.2.1"] and not pre_response,"host publisher exact source before release")
    nft(cn_helper,"delete","table","inet","pc398_observe")
    for container,label,helper,path in ((gateway,"gateway",gw_helper,"gateway"),(adapter,"ingress-adapter",gw_helper,"adapter"),(connector,"connector",cn_helper,"connector")):
        proof=wait(lambda:challenge(container,label),label+" challenge")
        expect(proof["namespace"]==ident[label.replace("ingress-adapter","adapter")]["net"],label+" guard exact namespace")
        execpy(helper,"import pathlib,sys;pathlib.Path(sys.argv[1]).write_text(sys.argv[2])","/run/"+path+"/allow.json",json.dumps(proof))
        wait(lambda:"READY" in docker("logs",container),label+" guarded READY")
    def host_probe():
        try:
            with socket.create_connection(("127.0.0.1",port),timeout=2) as s:
                s.settimeout(2);s.sendall(b"fabricated-pc398");return s.recv(64)==b"fabricated-pc398"
        except OSError:return False
    expect(host_probe(),"host-loopback exact connector→internal adapter→gateway echo")
    # Two bounded fabricated peers. Host-inlet probe peer has no service
    # outside its own controlled network, no external calls.
    peer_program="""
import threading
def run(p,udp=False):
    s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM if udp else socket.SOCK_STREAM)
    s.bind(("172.29.2.9",p))
    if not udp:s.listen()
    while True:
        if udp:
            d,a=s.recvfrom(64);s.sendto(d,a)
        else:
            c,_=s.accept()
            with c:
                c.settimeout(2)
                try:c.sendall(c.recv(64))
                except OSError:pass
for p,u in ((8443,False),(53,True),(9999,True)):threading.Thread(target=run,args=(p,u),daemon=True).start()
print("READY",flush=True);time.sleep(120)
"""
    peer=start("wrong-peer",BASE,common+["--user","65534:65534","--sysctl","net.ipv4.ip_unprivileged_port_start=53",
        "--network","name="+name+"-host-inlet,ip=172.29.2.9"],"import socket,time\n"+peer_program)
    tenant=start("tenant-b-dummy",BASE,common+["--user","65534:65534","--network","name="+name+"-private-b,ip=172.29.11.3"],
        "import socket,time\ns=socket.socket();s.bind(('172.29.11.3',8743));s.listen();print('READY',flush=True);time.sleep(120)")
    for d in (peer,tenant):wait(lambda:"READY" in docker("logs",d),"controlled peer ready")
    probe="""
import socket,sys,json
s=None
try:
 s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM if sys.argv[1]=='udp' else socket.SOCK_STREAM)
 s.settimeout(.8);s.connect((sys.argv[2],int(sys.argv[3])));s.sendall(b'synthetic');ok=s.recv(9)==b'synthetic'
except OSError:ok=False
finally:
 if s is not None:s.close()
print(json.dumps({'ok':ok}))
"""
    def attempt(container,protocol,ip,p):return json.loads(execpy(container,probe,protocol,ip,str(p)))["ok"]
    def count_rule(helper,hook,field,ip,proto,p):
        text=f"""table inet pc398_count {{
 counter seen {{
 }}
 chain observe {{
  type filter hook {hook} priority -101; policy accept;
  ip {field} {ip} {proto} dport {p} counter name seen
 }}
}}"""
        nft(helper,"-f","-",input=text)
    def counted(helper):
        rows=json.loads(nft(helper,"-j","list","counter","inet","pc398_count","seen"))["nftables"]
        n=next(x["counter"]["packets"] for x in rows if "counter" in x)
        nft(helper,"delete","table","inet","pc398_count");return n
    for protocol,p in (("tcp",8443),("udp",53),("udp",9999)):
        expect(attempt(peer,protocol,"172.29.2.9",p),"controlled peer echo listener "+protocol+str(p))
        count_rule(cn_helper,"output","daddr","172.29.2.9",protocol,p)
        expect(not attempt(connector,protocol,"172.29.2.9",p) and counted(cn_helper)>0,"connector denied counted "+protocol+str(p))
    count_rule(cn_helper,"input","saddr","172.29.2.9","tcp",8745)
    expect(not attempt(peer,"tcp","172.29.2.2",8745) and counted(cn_helper)>0,"connector wrong-source denied counted")
    count_rule(cn_helper,"output","daddr","172.29.11.3","tcp",8743)
    expect(not attempt(connector,"tcp","172.29.11.3",8743),"connector cross-tenant controlled deny")
    record("cross-tenant-attempt.json",{"attemptCount":counted(cn_helper)})
    # Process restart in exact connector namespace: stale marker is not proof.
    stale=challenge(connector,"connector")
    new_process=runtime+"\nhold_until_verified(Path('/run/start-gate/allow.json'),'connector')\nprint('RESTART-READY',flush=True)"
    child=subprocess.Popen(["docker","exec",connector,"python","-Bu","-c",new_process],stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
    try:
        if not select.select([child.stdout],[],[],8)[0]:raise RuntimeError("restart challenge timeout")
        fresh=json.loads(child.stdout.readline())
        expect(fresh["namespace"]==stale["namespace"] and fresh["challenge"]!=stale["challenge"],"fresh connector restart nonce")
        time.sleep(2);expect(child.poll() is None,"stale marker cannot release fresh connector guard")
        verify_policy(cn_helper,"connector-restart",cn_rules,apply=False)
        execpy(cn_helper,"import pathlib,sys;pathlib.Path('/run/connector/allow.json').write_text(sys.argv[1])",json.dumps(fresh))
        result,error=child.communicate(timeout=8);expect(child.returncode==0 and result.strip()=="RESTART-READY","fresh policy+nonce release restart")
    finally:
        if child.poll() is None:child.terminate()
    expect(host_probe(),"host loopback remains exact after restart guard proof")
    profile={}
    for id in owned["container"]:
        row=inspect("container",id);h=row["HostConfig"];label=row["Name"].split(name+"-")[-1]
        expect(h["ReadonlyRootfs"] and not h["Privileged"] and h["Memory"]>0 and h["PidsLimit"]>0 and h["NanoCpus"]>0,label+" bounded")
        profile[label]={"memory":h["Memory"],"pids":h["PidsLimit"],"cpus":h["NanoCpus"]}
    record("resources.json",{"containers":profile,"aggregate":{k:sum(x[k] for x in profile.values()) for k in ("memory","pids","cpus")}})
baseline=inventory();record("before.json",baseline)
record("source.json", {"runtimeSHA256":hashlib.sha256((SOURCE/"backend/hosted_deploy_runtime.py").read_bytes()).hexdigest(),
                     "deploymentSHA256":hashlib.sha256((SOURCE/"backend/hosted_deployment.py").read_bytes()).hexdigest(),
                     "nativeDeploymentSHA256":hashlib.sha256((SOURCE/"backend/docker_native_deployment.py").read_bytes()).hexdigest(),
                     "helperID":args.helper,"base":BASE})
status="failed"
try:run();status="passed"
finally:
    errors=[]
    for key,command in (("container",["container","rm","-f"]),("network",["network","rm"]),("volume",["volume","rm"])):
        for id in reversed(owned[key]):
            try:
                row=inspect(key,id)
                labels=row["Config"]["Labels"] if key=="container" else row["Labels"]
                actual_id=row["Name"] if key=="volume" else row["Id"]
                if actual_id!=id or labels.get("pc398.qualification")!=name:
                    raise RuntimeError("fixture ownership readback mismatch; refusing cleanup")
                docker(*command,id)
            except Exception:errors.append(key)
    after=inventory();record("after.json",after)
    record("result.json",{"status":status,"cleanupErrors":errors,"inventoryEqual":baseline==after})
    if errors or baseline!=after:raise RuntimeError("cleanup/inventory mismatch")
