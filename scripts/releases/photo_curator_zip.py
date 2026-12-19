"""Build a reproducible ChatGPT upload from Git blobs; never execute the skill."""
import argparse
import ast
import hashlib
import io
import json
import os
import re
import stat
import subprocess
import sys
import tempfile
import unicodedata
from pathlib import Path
from zipfile import ZIP_STORED, ZipFile, ZipInfo

PRODUCT = 'is-photo-curator'
SOURCE = 'examples/is-photo-curator/skill/' + PRODUCT
FILE_LIMIT = 25_000_000
ZIP_LIMIT = 50_000_000
COUNT_LIMIT = 500


def git(repo, *args):
    return subprocess.check_output(['git', '--no-replace-objects', '-C', str(repo), *args])


def sha(data):
    return hashlib.sha256(data).hexdigest()


def require(ok, msg):
    if not ok:
        raise ValueError(msg)


def entries(repo, commit):
    require(re.fullmatch('[0-9a-f]{40}', commit), 'Expected exact commit SHA')
    require(git(repo, 'cat-file', '-t', commit) == b'commit\n', 'Expected a commit')
    rows = git(repo, 'ls-tree', '-rlz', commit, '--', SOURCE, 'LICENSE').split(b'\0')[:-1]
    require(1 <= len(rows) <= COUNT_LIMIT, 'Too many or no files')
    result, seen, directories, total = {}, set(), {}, 0
    for row in rows:
        header, raw = row.split(b'\t', 1)
        mode, kind, oid, size = header.split()
        require(kind == b'blob' and mode in (b'100644', b'100755'), 'Only regular files are allowed')
        full = raw.decode('utf-8')
        name = 'LICENSE' if full == 'LICENSE' else full.removeprefix(SOURCE + '/')
        require(full == 'LICENSE' or full.startswith(SOURCE + '/'), 'Unexpected source')
        parts = name.split('/')
        require(all(re.fullmatch(r'[\w-][\w .-]*', p) and not p.endswith((' ','.')) and
                    p.lower() not in ('__macosx','__pycache__') for p in parts), 'Invalid file name: ' + name)
        key = unicodedata.normalize('NFC', name).casefold()
        require(key not in seen and not key.endswith(('.pyc','.pyo')), 'Duplicate or cached path: ' + name)
        require(key not in directories, 'File shadows a directory: ' + name)
        for i in range(1,len(parts)):
            parent = '/'.join(parts[:i])
            folded = unicodedata.normalize('NFC', parent).casefold()
            require(folded not in seen and directories.get(folded, parent) == parent,
                    'Archive paths collide: ' + name)
            directories[folded] = parent
        seen.add(key)
        total += int(size)
        require(int(size) <= FILE_LIMIT and total <= ZIP_LIMIT, 'Source exceeds package budget')
        body = git(repo, 'cat-file', 'blob', oid.decode('ascii'))
        require(len(body) == int(size), 'Git blob size mismatch')
        result[name] = (int(mode,8), body)
    require('LICENSE' in result and 'SKILL.md' in result, 'Missing skill manifest or license')
    require(sum(s.split('/')[-1] == 'skill.md' for s in seen) == 1, 'Multiple skill manifests')
    return result


def validate(files):
    body = files['SKILL.md'][1].decode()
    block = re.match(r'\A---\r?\n(.+?)\r?\n---\r?\n(.+)\Z', body, re.S)
    require(block is not None and block[2].strip(), 'Missing YAML header or instructions')
    # This exporter handles only the checked-in Curator manifest, not arbitrary
    # YAML skills. Require a two-key plain-string subset of the OpenAI format
    # so the same validator runs on the offline branch gate and release job.
    fields = {}
    for line in block[1].splitlines():
        row = re.fullmatch(r'(name|description): ([^\x00-\x1f]+)', line)
        require(row is not None, 'Expected one plain name and description in SKILL.md')
        key, value = row.groups()
        require(key not in fields, 'Duplicate front-matter key')
        require(value[0].isalnum() and value == value.strip() and ': ' not in value and
                ' #' not in value and not re.fullmatch(r'[+-]?[0-9][.0-9eE+-]*', value) and
                value.casefold() not in {'yes', 'no', 'on', 'off', 'y', 'n', 'true', 'false', 'null'},
                'Invalid plain front-matter string')
        fields[key] = value
    require(fields.get('name') == PRODUCT and 0 < len(fields.get('description', '')) <= 1024,
            'Invalid skill name or description')
    index = files['references/runtime.sha256'][1].decode().splitlines()
    require(index and re.fullmatch(r'# App revision [0-9a-f]{64}', index[0]), 'Invalid runtime revision')
    declared = {}
    for line in index[1:]:
        row = re.fullmatch(r'([0-9a-f]{64})  ((?:scripts|assets)/[^/]+)', line)
        require(row is not None, 'Invalid runtime manifest row')
        digest, name = row.groups()
        require(name in files and name not in declared and sha(files[name][1]) == digest,
                'Missing, duplicate or stale runtime file: ' + name)
        declared[name] = digest
    # Resolve the source's revision without executing even its imports on a release runner.
    module = ast.parse(files['scripts/workspace.py'][1])
    lists = {}
    for a in module.body:
        if isinstance(a, ast.Assign) and len(a.targets)==1 and isinstance(a.targets[0], ast.Name):
            var = a.targets[0].id
            if var in ('MODULES', 'ASSETS'):
                require(var not in lists, 'Duplicate runtime declaration: ' + var)
                vals = ast.literal_eval(a.value)
                require(isinstance(vals, (list,tuple)) and all(isinstance(v,str) for v in vals),
                        'Invalid runtime declaration')
                lists[var] = vals
    order = ['scripts/'+v for v in lists['MODULES']] + ['assets/'+v for v in lists['ASSETS']]
    require(set(declared) == set(order).union(n for n in files if n.startswith('scripts/'))
            and len(order)==len(set(order)), 'Runtime manifest coverage mismatch')
    digest = hashlib.sha256()
    for name in order:
        digest.update(files[name][1])
    require(digest.hexdigest() == index[0].split()[-1], 'Runtime revision mismatch')
    return digest.hexdigest()


def pack(repo, commit, dest):
    files = entries(repo, commit)
    revision = validate(files)
    buf = io.BytesIO()
    # Stored members avoid zlib-version differences; currently the entire skill is <2 MB.
    with ZipFile(buf,'w', compression=ZIP_STORED) as z:
        for name, (mode, data) in sorted(files.items()):
            info = ZipInfo(PRODUCT+'/'+name, date_time=(1980,1,1,0,0,0))
            info.create_system = 3
            info.external_attr = (stat.S_IFREG | (mode & 0o777)) << 16
            z.writestr(info,data)
    result = buf.getvalue()
    require(len(result) <= ZIP_LIMIT, 'ZIP exceeds upload budget')
    with ZipFile(buf) as z:
        require(z.testzip() is None and all(z.read(PRODUCT+'/'+n) == d for n, (_,d) in files.items()),
                'ZIP failed readback')
    dst = Path(dest)
    # Existing files are never overwritten; an exact rerun is safe.
    with tempfile.NamedTemporaryFile(dir=dst.parent) as stage:
        stage.write(result)
        stage.flush()
        try:
            os.link(stage.name, dst)
        except FileExistsError:
            require(not dst.is_symlink() and dst.is_file() and dst.stat().st_size == len(result)
                    and dst.read_bytes() == result, 'Output exists with different content')
    return dict(product=PRODUCT, commit=commit, runtime_revision=revision,
                files=len(files), bytes=len(result), sha256=sha(result))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo', type=Path, required=True)
    parser.add_argument('--commit', required=True)
    parser.add_argument('--out', type=Path, required=True)
    args=parser.parse_args()
    try:
        print(json.dumps(pack(args.repo,args.commit,args.out), sort_keys=True))
    except (ValueError, KeyError, OSError, subprocess.CalledProcessError, SyntaxError) as e:
        sys.exit('Not packaged: '+str(e))
