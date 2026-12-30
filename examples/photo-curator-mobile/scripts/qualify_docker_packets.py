#!/usr/bin/env python3
"""Private, isolated, model-free Docker Desktop packet qualification.
Deliberately uses internal-only uplink and local synthetic sink; not deployable.
No execution until exact helper image ID is supplied by release lead.
"""
import argparse, hashlib, json, os, pathlib, re, secrets, select, stat, subprocess, sys, time
SOURCE = pathlib.Path(__file__).resolve().parents[1]
BASE = "python@sha256:bf88c40985006a79ca25458159a4da1dffc457f9ae234e948b2d6df56ca5ebd2"
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--allow-disposable-fixture", action="store_true",
                    help="Explicitly authorize temporary locally isolated synthetic Docker resources")
parser.add_argument("--helper", required=True, help="Existing reviewed immutable local nft helper image config ID")
parser.add_argument("--output-dir", required=True, type=pathlib.Path,
                    help="Already-existing owner-private evidence directory (mode 0700 or stricter)")
args = parser.parse_args()
if not args.allow_disposable_fixture:
    parser.error("--allow-disposable-fixture required")
if not re.fullmatch(r"sha256:[a-f0-9]{64}", args.helper):
    parser.error("exact immutable local helper image config ID required")
try:
    info = args.output_dir.lstat()
except OSError:
    parser.error("output directory must already exist")
if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
    parser.error("output directory must be owner-private and not a symlink")
P = args.output_dir.resolve()
sys.path.insert(0, str(SOURCE))
from backend.hosted_deployment import build_plan, AUTHORITY

tag="pc398qual-"+secrets.token_hex(5)
out=P/tag;out.mkdir(mode=0o700)
umask=os.umask(0o077)
created={"containers":[],"networks":[],"volumes":[]}
app={};ctrl={};gate={};ips={}; events=[]
def docker(*a,input=None,timeout=40):
    r=subprocess.run(["docker",*map(str,a)],input=input,text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=timeout)
    if r.returncode:
        (out/"last-command-error.log").write_text(r.stderr[:2000])
        raise RuntimeError("Docker command failed: "+str(a[0])+" ("+str(r.returncode)+")")
    return r.stdout.strip()
def inspect(kind,id):
    return json.loads(docker(kind,"inspect",id))[0]
def inventory():
    return {k:sorted(docker(*v).splitlines()) for k,v in {
        "containers":["container","ls","-aq","--no-trunc"],"networks":["network","ls","-q","--no-trunc"],
        "volumes":["volume","ls","-q"]}.items()}
def record(name,body):
    (out/name).write_text(json.dumps(body,sort_keys=True,indent=2)+"\n")
def event(name,body=True):
    events.append({"name":name,"result":body})
    record("events.json",events)
def require(ok,label):
    if not ok: raise RuntimeError("qualification failed: "+label)
    event(label)
def start(name,image,flags,command):
    id=docker("run","-d","--pull","never","--name",tag+"-"+name,"--label","pc398.qualification="+tag,*flags,image,*command)
    created["containers"].append(id)
    return id
def query(container,code,*a,timeout=20):
    return docker("exec","-i",container,"python","-B","-",*a,input=code,timeout=timeout)
def nft(container,*a,input=None):
    return docker("exec","-i",container,"nft",*a,input=input)
def wait_for(fn,label,deadline=15):
    end=time.monotonic()+deadline
    while time.monotonic()<end:
        try:
            value=fn()
            if value: return value
        except RuntimeError:pass
        time.sleep(.25)
    raise RuntimeError("timeout: "+label)
runtime=(SOURCE/"backend/hosted_deploy_runtime.py").read_text()
guarded=runtime.rsplit('if __name__ == "__main__":',1)[0]
echo="""
import socket,threading,time
def echo(host,port):
    s=socket.socket();s.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1);s.bind((host,port));s.listen()
    def run():
        while True:
            c,_=s.accept()
            with c:
                c.settimeout(2)
                try:
                    d=c.recv(64);c.sendall(d)
                except OSError:pass
    threading.Thread(target=run,daemon=True).start()
def udp(host,port):
    s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM);s.bind((host,port))
    def run():
        while True:
            d,a=s.recvfrom(64);s.sendto(d,a)
    threading.Thread(target=run,daemon=True).start()
"""
identity="""
import os,json
status=dict(x.split(":",1) for x in open("/proc/self/status") if ":" in x)
print(json.dumps({"uid":os.getuid(),"net":os.stat("/proc/self/ns/net").st_ino,
"pid":os.stat("/proc/self/ns/pid").st_ino,"cap":int(status["CapEff"].strip(),16),
"prm":int(status["CapPrm"].strip(),16),"bnd":int(status["CapBnd"].strip(),16),
"nnp":status["NoNewPrivs"].strip()}))
"""
connect="""
import socket,sys,json
family=socket.AF_INET6 if sys.argv[1]=='6' else socket.AF_INET
kind=socket.SOCK_DGRAM if sys.argv[2]=='udp' else socket.SOCK_STREAM
s=None
try:
    s=socket.socket(family,kind);s.settimeout(.9)
    s.connect((sys.argv[3],int(sys.argv[4])));s.sendall(b'fabricated-pc398')
    print(json.dumps({'ok':s.recv(64)==b'fabricated-pc398'}))
except OSError as e:print(json.dumps({'ok':False,'errno':e.errno}))
finally:
    if s is not None:s.close()
"""
# The six policies originate from the exact deployment generator. No traffic
# targets the public-looking placeholder used solely to generate rules.
now=int(time.time())
plan=build_plan("synthetic",BASE,AUTHORITY,"1.1.1.1",dict(a="a"*64,b="b"*64,c="c"*64),now,now+60)
common=["--read-only","--cap-drop","ALL","--security-opt","no-new-privileges","--pids-limit","48","--memory","128m","--memory-swap","128m","--cpus",".25"]
helper_flags=["--read-only","--cap-drop","ALL","--cap-add","NET_ADMIN","--security-opt","no-new-privileges","--pids-limit","32","--memory","64m","--memory-swap","64m","--cpus",".25","--user","0:0"]
def challenge(container,label):
    raw=docker("logs",container)
    for line in reversed(raw.splitlines()):
        try:r=json.loads(line)
        except ValueError:continue
        if isinstance(r,dict) and set(r)=={"service","challenge","namespace"} and r["service"]==label:return r
def install(name):
    a=json.loads(query(app[name],identity));h=json.loads(query(ctrl[name],identity))
    require(a["net"]==h["net"] and a["pid"]!=h["pid"] and a["cap"]==a["prm"]==a["bnd"]==0 and h["cap"]==h["prm"]==h["bnd"]==4096 and a["nnp"]==h["nnp"]=="1",
            name+" exact namespace/capabilities")
    require(a["uid"]!=0 and h["uid"]==0,name+" UID separation")
    source=plan["nft"][name]
    (out/(name+".nft")).write_text(source)
    nft(ctrl[name],"-f","-",input=source)
    actual=json.loads(nft(ctrl[name],"-j","list","table","inet","photo_hosted"))
    record(name+"-nft.json",actual)
    chains={x["chain"]["name"]:x["chain"] for x in actual["nftables"] if "chain" in x}
    require(set(chains)=={"input","output","forward"} and all(c["policy"]=="drop" and c["prio"]==-100 for c in chains.values()),name+" base chains drop")
    # Independently map each exact source statement into nft 1.1.5 JSON.
    # Rule order, match op, state set, address, exact port/range, verdict.
    expected=[]
    state=lambda op,right: {"match":{"left":{"ct":{"key":"state"}},"op":op,"right":right}}
    match=lambda protocol,field,right: {"match":{"left":{"payload":{"field":field,"protocol":protocol}},"op":"==","right":right}}
    chain=None
    for line in source.splitlines():
        line=line.strip()
        if line.startswith("chain "):
            chain=line.split()[1]
        elif line=="ct state invalid drop":
            expected.append((chain,[state("in","invalid"),{"drop":None}]))
        elif line.startswith("ip "):
            m=re.fullmatch(r"ip (saddr|daddr) (\S+) tcp (dport|sport) (\d+(?:-\d+)?) ct state (\{ new, established \}|established) accept",line)
            if not m: raise RuntimeError("unexpected exact source rule")
            direction,address,portdir,port,ct=m.groups()
            port=json.loads(port) if "-" not in port else {"range":list(map(int,port.split("-")))}
            right={"set":["established","new"]} if ct.startswith("{") else "established"
            expected.append((chain,[match("ip",direction,address),match("tcp",portdir,port),
                state("==" if isinstance(right,dict) else "in",right),{"accept":None}]))
    found=[(x["rule"]["chain"],x["rule"]["expr"]) for x in actual["nftables"] if "rule" in x]
    require(found==expected,name+" exact ordered rule readback")
    sets=[x["set"] for x in actual["nftables"] if "set" in x]
    require((len(sets)==1 and sets[0]["name"]=="provider4" and sets[0]["type"]=="ipv4_addr" and sets[0]["flags"]==["timeout"])
            if name=="relay-a" else not sets,name+" exact set policy")
    c=wait_for(lambda:challenge(app[name],name),name+" fresh guard challenge")
    require(c["namespace"]==a["net"],name+" guard challenge namespace")
    query(ctrl[name],"import pathlib,sys;pathlib.Path('/run/start-gate/allow.json').write_text(sys.argv[1])",json.dumps(c))
    wait_for(lambda:"READY" in docker("logs",app[name]),name+" release")
def application(name,links,uid,body,relay=False):
    volume=tag+"-gate-"+name
    docker("volume","create","--label","pc398.qualification="+tag,volume);created["volumes"].append(volume)
    gate[name]=volume
    # All app networks are internal, even the dummy uplink. Start guard blocks
    # listener before firewall controller readback.
    flags=common+["--user",str(uid)+":"+str(uid),"--mount",f"type=volume,src={volume},dst=/run/start-gate,readonly",
        "--sysctl","net.ipv4.ip_unprivileged_port_start="+("443" if relay else "1024"),"--sysctl","net.ipv6.conf.all.disable_ipv6=1"]
    for net,address in links.items():flags += ["--network","name="+tag+"-"+net+",ip="+address]
    program=guarded+"\nhold_until_verified(Path('/run/start-gate/allow.json'),"+repr(name)+")\n"+body
    app[name]=start(name,BASE,flags,["python","-Bu","-c",program])
    ctrl[name]=start("ctl-"+name,args.helper,helper_flags+["--network","container:"+app[name],
        "--mount",f"type=volume,src={volume},dst=/run/start-gate"],["python","-B","-c","import time;time.sleep(600)"])
    install(name)
def probe(name,dest,port,allowed,proto="tcp",family="4"):
    result=json.loads(query(app[name],connect,family,proto,dest,str(port)))
    require(result["ok"] is allowed,f"{name} {proto}/{family} {dest}:{port} expected {'allow' if allowed else 'deny'}")
def counter_add(name,id,dest,port,proto="tcp",hook="output",direction="daddr"):
    # Separate observer base chain at -101, ACCEPT policy: counts attempted
    # packets before the exact protected -100 drop chain. No verdict changes.
    text=f"""table inet pc398_observe {{
 counter {id} {{
 }}
 chain observe {{
  type filter hook {hook} priority -101; policy accept;
  ip {direction} {dest} {proto} dport {port} counter name {id}
 }}
}}
"""
    nft(ctrl[name],"-f","-",input=text)
def counter_read(name,id):
    rows=json.loads(nft(ctrl[name],"-j","list","counter","inet","pc398_observe",id))["nftables"]
    return next(r["counter"]["packets"] for r in rows if "counter" in r)
def run():
    for name,image in (("base",BASE),("helper",args.helper)):
        data=inspect("image",image)
        require(data["Architecture"]=="arm64" and data["Os"]=="linux" and
                data["Id"]==(BASE.partition("@")[2] if name=="base" else args.helper),name+" exact pinned arm64 image")
    # Fail safely on Docker overlap; never alter or reuse existing networks.
    for net,details in plan["compose"]["networks"].items():
        n=details["ipam"]["config"][0]
        id=docker("network","create","--internal","--driver","bridge","--subnet",n["subnet"],"--gateway",n["gateway"],"--label","pc398.qualification="+tag,tag+"-"+net)
        created["networks"].append(id)
        require(inspect("network",id)["Internal"] is True,net+" isolated")
    # Dummy sink and wrong peer in controlled networks only. No provider/DNS.
    sink=start("sink",BASE,common+["--user","65534:65534","--sysctl","net.ipv4.ip_unprivileged_port_start=443","--network","name="+tag+"-uplink-a,ip=172.28.20.9"],
               ["python","-Bu","-c",echo+"\necho('172.28.20.9',443); echo('172.28.20.9',8443);print('READY',flush=True);time.sleep(600)"])
    wrong=start("wrong-peer",BASE,common+["--user","65534:65534","--sysctl","net.ipv4.ip_unprivileged_port_start=53","--network","name="+tag+"-private-a,ip=172.28.10.9","--network","name="+tag+"-ingress,ip=172.28.1.9"],
                ["python","-Bu","-c",echo+"\necho('172.28.10.9',8443);udp('172.28.10.9',53);udp('172.28.10.9',9999);print('READY',flush=True);time.sleep(600)"])
    wait_for(lambda:"READY" in docker("logs",sink),"sink readiness")
    wait_for(lambda:"READY" in docker("logs",wrong),"wrong-peer readiness")
    services=plan["compose"]["services"]
    def links(name):return {n:d["ipv4_address"] for n,d in services[name]["networks"].items()}
    for idx,slot in enumerate("abc"):
        node="worker-"+slot;addr=links(node)["private-"+slot]
        application(node,links(node),22000+idx,echo+f"\necho('{addr}',8743);echo('127.0.0.1',40000);print('READY',flush=True);time.sleep(600)")
    application("gateway",links("gateway"),22020,echo+"\necho('172.28.1.2',8744);echo('127.0.0.1',8743); print('READY',flush=True);time.sleep(600)")
    application("relay-a",links("relay-a"),22010,"\nwith FixedRelay('172.28.10.4',443,'172.28.10.3','172.28.20.9',443) as srv:\n print('READY',flush=True);srv.serve_forever()\n",relay=True)
    for dest,port,protocol in (("172.28.10.9",8443,"tcp"),("172.28.10.9",53,"udp"),("172.28.10.9",9999,"udp")):
        require(json.loads(query(wrong,connect,"4",protocol,dest,str(port)))["ok"],f"controlled wrong-peer {protocol} {port} ready")
    require(json.loads(query(sink,connect,"4","tcp","172.28.20.9","8443"))["ok"],"controlled high-port sink ready")
    # Positive gateway/worker and loopback routes.
    for idx,slot in enumerate("abc"):probe("gateway",f"172.28.{10+idx}.3",8743,True)
    probe("gateway","127.0.0.1",8743,True);probe("worker-a","127.0.0.1",40000,True)
    # relay starts with empty timed set, then local qualification-only target.
    probe("worker-a","172.28.10.4",443,False)
    nft(ctrl["relay-a"],"add","element","inet","photo_hosted","provider4","{172.28.20.9 timeout 4s}")
    record("relay-timed-element.json",json.loads(nft(ctrl["relay-a"],"-j","-n","list","set","inet","photo_hosted","provider4")))
    probe("worker-a","172.28.10.4",443,True)
    time.sleep(5)
    probe("worker-a","172.28.10.4",443,False)
    record("relay-expired-element.json",json.loads(nft(ctrl["relay-a"],"-j","-n","list","set","inet","photo_hosted","provider4")))
    nft(ctrl["relay-a"],"add","element","inet","photo_hosted","provider4","{172.28.20.9 timeout 60s}")
    record("relay-renewed-element.json",json.loads(nft(ctrl["relay-a"],"-j","-n","list","set","inet","photo_hosted","provider4")))
    probe("worker-a","172.28.10.4",443,True)
    # TCP/UDP blocked at source, observe attempted packets not absent peer.
    for n,d,p,proto in (("worker-a","172.28.10.9",8443,"tcp"),("worker-a","172.28.10.9",53,"udp"),
                        ("worker-a","172.28.10.9",9999,"udp"),("relay-a","172.28.20.9",8443,"tcp")):
        counter_add(n,"attempt",d,p,proto);probe(n,d,p,False,proto);require(counter_read(n,"attempt")>0,n+" denied packet attempted")
        nft(ctrl[n],"delete","table","inet","pc398_observe")
    probe("worker-b","172.28.10.3",8743,False)
    probe("worker-a","172.28.11.3",8743,False)
    probe("worker-a","::1",40000,False,family="6")
    counter_add("gateway","attempt","172.28.1.9",8744,hook="input",direction="saddr")
    result=json.loads(query(wrong,connect,"4","tcp","172.28.1.2","8744"));require(result["ok"] is False,"non-host ingress peer denied")
    require(counter_read("gateway","attempt")>0,"non-host ingress packet attempted")
    nft(ctrl["gateway"],"delete","table","inet","pc398_observe")
    # Verify stale marker cannot release fresh guard in same app namespace.
    cmd=guarded+"\nhold_until_verified(Path('/run/start-gate/allow.json'),'worker-a')\nprint('RESTART-READY',flush=True)"
    child=subprocess.Popen(["docker","exec",app["worker-a"],"python","-Bu","-c",cmd],stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
    try:
        if not select.select([child.stdout],[],[],8)[0]:raise RuntimeError("restart challenge timeout")
        line=child.stdout.readline(); fresh=json.loads(line)
        old=challenge(app["worker-a"],"worker-a")
        require(fresh["service"]==old["service"] and fresh["namespace"]==old["namespace"] and fresh["challenge"]!=old["challenge"],"same namespace fresh restart challenge")
        time.sleep(2);require(child.poll() is None,"stale marker does not release new guard")
        query(ctrl["worker-a"],"import pathlib,sys;pathlib.Path('/run/start-gate/allow.json').write_text(sys.argv[1])",json.dumps(fresh))
        stdout,stderr=child.communicate(timeout=8);require(child.returncode==0 and stdout.strip()=="RESTART-READY","fresh marker releases new guard")
    finally:
        if child.poll() is None: child.terminate()
    # Resource/profile readback of all our apps and helpers and dummy peers.
    summary={}
    for id in created["containers"]:
        row=inspect("container",id);h=row["HostConfig"]
        require(h["ReadonlyRootfs"] and not h["Privileged"] and not h["PortBindings"] and h["Memory"]>0 and h["PidsLimit"]>0 and h["NanoCpus"]>0,
                row["Name"].split(tag+"-")[-1]+" bounded/no ports")
        summary[row["Name"].split(tag+"-")[-1]]={"memory":h["Memory"],"pids":h["PidsLimit"],"nanoCpus":h["NanoCpus"]}
    record("resources.json",{"containers":summary,"aggregate":{k:sum(v[k] for v in summary.values()) for k in ("memory","pids","nanoCpus")}})
baseline=inventory();record("before.json",baseline)
record("source.json", {"runtimeSHA256": hashlib.sha256((SOURCE/"backend/hosted_deploy_runtime.py").read_bytes()).hexdigest(),
                       "deploymentSHA256": hashlib.sha256((SOURCE/"backend/hosted_deployment.py").read_bytes()).hexdigest(),
                       "helperID": args.helper, "base": BASE})
status="failed"
try:
    run();status="passed"
finally:
    errors=[]
    for key,command in (("containers",["container","rm","-f"]),("networks",["network","rm"]),("volumes",["volume","rm"])):
        for id in reversed(created[key]):
            try:
                kind = {"containers":"container","networks":"network","volumes":"volume"}[key]
                row = inspect(kind,id)
                labels = row["Config"]["Labels"] if kind=="container" else row["Labels"]
                actual_id = row["Name"] if kind=="volume" else row["Id"]
                if actual_id != id or labels.get("pc398.qualification") != tag:
                    raise RuntimeError("fixture ownership readback mismatch; refusing cleanup")
                docker(*command,id)
            except Exception:errors.append(key)
    after=inventory();record("after.json",after)
    record("result.json",{"status":status,"cleanupErrors":errors,"inventoryEqual":baseline==after,"events":len(events)})
    if errors or baseline!=after: raise RuntimeError("cleanup/inventory mismatch")
print("PASS: isolated model-free Docker Desktop policy qualification")
