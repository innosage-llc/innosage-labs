"""Offline, real Linux kernel confinement probe; only Linux is applicable."""
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import unittest

from backend.review_support import transport


class LinuxSandbox(unittest.TestCase):
    def test_real_filesystem_and_socket_gate(self):
        with tempfile.TemporaryDirectory() as temp, socket.socket() as gate, socket.socket() as unrelated:
            work = Path(temp).resolve() / "turn"
            work.mkdir(mode=0o700)
            secret = work.parent / "forbidden"
            secret.write_text("synthetic blocked")
            gate.bind(("127.0.0.1",0))
            unrelated.bind(("127.0.0.1",0))
            gate.listen()
            unrelated.listen()
            port, other = gate.getsockname()[1], unrelated.getsockname()[1]
            self.assertGreaterEqual(port,32768)
            script = work / "probe.py"
            script.write_text(f"""
import json, socket, pathlib, subprocess, sys
def denied(fn):
    try:
        fn()
    except PermissionError:
        return True
    return False
local=pathlib.Path('writable')
local.write_text('ok')
def read_secret(): pathlib.Path({str(secret)!r}).read_text()
def overwrite_secret(): pathlib.Path({str(secret)!r}).write_text('no')
def other_port(): socket.create_connection(('127.0.0.1',{other}), timeout=0.5)
def udp(): socket.socket(socket.AF_INET,socket.SOCK_DGRAM)
def unix(): socket.socket(socket.AF_UNIX,socket.SOCK_STREAM)
def datagram_pair(): socket.socketpair(socket.AF_UNIX,socket.SOCK_DGRAM)
with socket.create_connection(('127.0.0.1',{port}),timeout=0.5): pass
descendant=subprocess.run([sys.executable,'-I','-B','-c', 'import pathlib; pathlib.Path('+repr({str(secret)!r})+').read_text()'],capture_output=True)
first,second=socket.socketpair()
first.close(); second.close()
print(json.dumps([denied(read_secret),denied(overwrite_secret),denied(other_port),denied(udp),denied(unix),denied(datagram_pair),local.read_text()=='ok',descendant.returncode!=0]))
""")
            helper = Path(transport.__file__).with_name("linux_sandbox.py")
            r = subprocess.run([sys.executable,"-I","-B",str(helper),str(work),str(port),str(script)],
                               cwd=work,env={"HOME":str(work),"TMPDIR":str(work),"PATH":"/usr/bin:/bin"},
                               capture_output=True,text=True,timeout=10)
            self.assertEqual(r.returncode,0,r.stderr)
            self.assertEqual(json.loads(r.stdout),[True]*8)
            self.assertEqual(secret.read_text(),"synthetic blocked")

# This is a Linux-only test; Mac native suite does not report it as a skip or as proof.
if sys.platform != "linux":
    del LinuxSandbox
