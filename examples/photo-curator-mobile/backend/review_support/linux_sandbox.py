"""Fail-closed Linux SDK child confinement. Requires Landlock >=4 and seccomp.

Landlock restricts TCP destination *port*, not IP; an independently enforced
worker egress policy must additionally prohibit external high-port TCP.
"""
import ctypes as C
import errno
import os
from pathlib import Path
import platform
import stat
import sys

LIB = C.CDLL(None, use_errno=True)
LIB.syscall.restype = C.c_long
LIB.prctl.restype = C.c_int

FS_ABI4 = (1 << 15) - 1
IOCTL_DEV = 1 << 15
READ = (1 << 0) | (1 << 2) | (1 << 3)
FILE_ONLY = (1 << 0) | (1 << 1) | (1 << 2) | (1 << 14) | IOCTL_DEV
MAKE_DEVICES = (1 << 6) | (1 << 11)


class Ruleset(C.Structure):
    _fields_ = [("fs", C.c_uint64), ("net", C.c_uint64), ("scoped", C.c_uint64)]


class PathRule(C.Structure):
    _pack_ = 1
    _fields_ = [("rights", C.c_uint64), ("fd", C.c_int32)]


class NetRule(C.Structure):
    _fields_ = [("rights", C.c_uint64), ("port", C.c_uint64)]


class Filter(C.Structure):
    _fields_ = [("code", C.c_uint16), ("jt", C.c_uint8), ("jf", C.c_uint8), ("k", C.c_uint32)]


class Program(C.Structure):
    _fields_ = [("length", C.c_uint16), ("filter", C.POINTER(Filter))]


def checked(result):
    if result < 0:
        raise OSError(C.get_errno(), "Linux confinement unavailable")
    return result


def abi():
    if sys.platform != "linux":
        raise RuntimeError("Linux confinement required")
    return checked(LIB.syscall(444, None, C.c_size_t(0), C.c_uint(1)))


def allow_path(rules, path, rights):
    path = Path(path)
    if not path.exists():
        return
    fd = os.open(path, os.O_PATH | os.O_CLOEXEC)
    try:
        if not stat.S_ISDIR(os.fstat(fd).st_mode):
            rights &= FILE_ONLY
        rule = PathRule(rights, fd)
        checked(LIB.syscall(445, rules, 1, C.byref(rule), 0))
    finally:
        os.close(fd)


def landlock(root, port, script):
    version = abi()
    if version < 4:
        raise RuntimeError("Landlock filesystem and TCP ABI 4 required")
    fs = FS_ABI4 | (IOCTL_DEV if version >= 5 else 0)
    # Scoped abstract UNIX sockets/signals when the host supports ABI 6.
    rule = Ruleset(fs, 3, 3 if version >= 6 else 0)
    fd = checked(LIB.syscall(444, C.byref(rule), C.c_size_t(24 if version >= 6 else 16), 0))
    try:
        # Reviewed image layout. Never allow a project root, arbitrary sys.path,
        # /proc, /state, /run, whole /etc, or the user's existing home.
        for path in ("/bin", "/sbin", "/lib", "/lib64", "/usr/bin", "/usr/lib",
                     "/usr/lib64", "/usr/local/bin", "/usr/local/lib",
                     "/usr/share/zoneinfo", "/etc/ssl/certs", "/etc/ld.so.cache",
                     "/etc/ld-musl-aarch64.path", "/etc/ld-musl-x86_64.path",
                     "/etc/localtime", "/etc/passwd", "/etc/group"):
            allow_path(fd, path, READ)
        for path in ("/dev/random", "/dev/urandom"):
            allow_path(fd, path, 1 << 2)
        allow_path(fd, "/dev/null", (1 << 1) | (1 << 2))
        allow_path(fd, script, READ)
        allow_path(fd, root, fs & ~MAKE_DEVICES)
        # No bind permission; connect only to the high ephemeral gate port.
        network = NetRule(2, port)
        checked(LIB.syscall(445, fd, 2, C.byref(network), 0))
        checked(LIB.syscall(446, fd, 0))
    finally:
        os.close(fd)


def seccomp():
    machine = platform.machine()
    # Native Linux syscall tables. Unknown or compatibility architectures fail
    # closed; x32 numbers on x86 are explicitly refused.
    common = (425, 426, 427, 438)  # io_uring + cross-process descriptor access
    if machine in ("aarch64", "arm64"):
        arch, socket, pair = 0xC00000B7, 198, 199
        denied = common + (117, 270, 271, 280, 282, 265, 40, 39, 41, 97, 268, 241, 219, 217, 218)
    elif machine == "x86_64":
        arch, socket, pair = 0xC000003E, 41, 53
        denied = common + (101, 310, 311, 321, 323, 304, 165, 166, 155, 272, 308, 298, 250, 248, 249)
    else:
        raise RuntimeError("Unknown Linux audit architecture")
    load, jeq, jge, band, ret = 0x20, 0x15, 0x35, 0x54, 0x06
    reject, permit, kill = 0x00050000 | errno.EPERM, 0x7fff0000, 0x80000000
    code = [(load,0,0,4), (jeq,1,0,arch), (ret,0,0,kill), (load,0,0,0),
            (jge,0,1,0x40000000), (ret,0,0,kill)]
    for syscall in denied:
        code.extend([(jeq,0,1,syscall), (ret,0,0,reject)])
    # AF_INET + SOCK_STREAM + TCP or default protocol only. No UDP, IPv6,
    # raw/packet/netlink/abstract filesystem UNIX sockets. The SDK may use
    # socketpair(AF_UNIX) to wake its own internal event loop.
    stream = [(load,0,0,16), (jeq,1,0,2), (ret,0,0,reject),
              (load,0,0,24), (band,0,0,0xF), (jeq,1,0,1), (ret,0,0,reject),
              (load,0,0,32), (jeq,2,0,0), (jeq,1,0,6), (ret,0,0,reject), (ret,0,0,permit)]
    unix = [(load,0,0,16), (jeq,1,0,1), (ret,0,0,reject),
            (load,0,0,24), (band,0,0,0xF), (jeq,1,0,1), (ret,0,0,reject),
            (load,0,0,32), (jeq,1,0,0), (ret,0,0,reject), (ret,0,0,permit)]
    code += [(jeq,0,len(stream),socket)] + stream + [(jeq,0,len(unix),pair)] + unix + [(ret,0,0,permit)]
    filters = (Filter * len(code))(*(Filter(*row) for row in code))
    program = Program(len(filters), filters)
    checked(LIB.prctl(22, 2, C.byref(program), 0, 0))


def confine(root, port, script):
    root, script = Path(root), Path(script)
    info = root.lstat()
    if (root != root.resolve() or root != Path.cwd() or not stat.S_ISDIR(info.st_mode)
            or info.st_uid != os.geteuid() or info.st_mode & 0o077
            or not 32768 <= port <= 65535
            or script != script.resolve() or not script.is_file()):
        raise ValueError("Unsafe sandbox inputs")
    checked(LIB.prctl(38,1,0,0,0))  # no_new_privs before either restriction
    landlock(root, port, script)
    seccomp()


if __name__ == "__main__":
    try:
        root, port, script = sys.argv[1:]
        confine(root, int(port), script)
        os.execv(sys.executable, [sys.executable, "-I", "-B", script])
    except Exception:
        # No path, input, credential, or syscall details in production stderr.
        sys.exit("Linux SDK confinement unavailable")
