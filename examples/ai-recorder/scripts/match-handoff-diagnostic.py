"""Compare one authorized candidate. No network/database or inventory access."""
import argparse
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import stat

DOMAIN = b'innosage:recorder:staging-pro-handoff:v1\0'


def field(path: Path, name, pattern):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or info.st_mode & 0o077:
            raise ValueError("protection")
        raw = stream.read(513)
    if len(raw) > 512:
        raise ValueError("input size")
    def one(pairs):
        if len(pairs) != 1 or pairs[0][0] != name:
            raise ValueError("input fields")
        return dict(pairs)
    value = json.loads(raw, object_pairs_hook=one)
    if not isinstance(value, dict) or not isinstance(value.get(name), str) or not re.fullmatch(pattern, value[name]):
        raise ValueError("input value")
    return value[name]


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--candidate-file', type=Path, required=True, help='Private JSON from one pre-authorized Router receipt')
    p.add_argument('--reference-file', type=Path, required=True, help='Private JSON with the selected Recorder support reference')
    args = p.parse_args()
    try:
        session = field(args.candidate_file, 'session_id', r'tx_[A-Za-z0-9_-]{32}')
        reference = field(args.reference_file, 'reference', r'RH1-[0-9a-f]{64}')
        matched = hmac.compare_digest(reference, 'RH1-' + hashlib.sha256(DOMAIN + session.encode('ascii')).hexdigest())
    except (OSError, ValueError, RecursionError):
        print(json.dumps({'error': 'Protected input unavailable or invalid.'}))
        return 2
    print(json.dumps({'candidate_match': matched, 'proves_acceptance': False}))
    return 0 if matched else 1


if __name__ == '__main__':
    raise SystemExit(main())
