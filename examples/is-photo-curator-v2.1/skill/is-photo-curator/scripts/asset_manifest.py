"""Rewrite local path fields in a Diffusion Studio asset manifest."""
import json
import os
import re
import stat
import tempfile

from platform_io import Path, replace_file, sync_directory

HEADER = b'# Diffusion Studio asset library.'
PATH_FIELD = re.compile(r'^(    (?:path|source):[ \t]+)([^\r\n]*)(\r?\n?)$')


def render(original, root, operations):
    replacements = {}
    for op in operations:
        if op['state'] != 'moved':
            continue
        source, destination = op['source'], op['destination']
        if not Path(source).is_relative_to(root) or not Path(destination).is_relative_to(root):
            continue
        relative_source = Path(source).relative_to(root).as_posix()
        relative_destination = Path(destination).relative_to(root).as_posix()
        replacements[source] = destination
        replacements[relative_source] = relative_destination
        replacements['./' + relative_source] = './' + relative_destination

    lines = []
    in_assets = False
    for line in original.decode('utf-8').splitlines(keepends=True):
        if line.startswith('assets:'):
            in_assets = line.rstrip() == 'assets:'
        elif line.strip() and not line.startswith((' ', '#')):
            in_assets = False
        match = PATH_FIELD.fullmatch(line) if in_assets else None
        if match:
            prefix, raw, ending = match.groups()
            if raw.startswith('"'):
                try:
                    value, end = json.JSONDecoder().raw_decode(raw)
                except ValueError:
                    value = None
                if value in replacements:
                    line = prefix + json.dumps(replacements[value], ensure_ascii=False) + raw[end:] + ending
            elif raw.startswith("'"):
                scalar = re.match(r"'((?:[^']|'')*)'", raw)
                value = scalar[1].replace("''", "'") if scalar else None
                if value in replacements:
                    value = replacements[value].replace("'", "''")
                    line = prefix + "'" + value + "'" + raw[scalar.end():] + ending
            else:
                value = re.split(r'[ \t]+(?=#)', raw, maxsplit=1)[0].rstrip()
                if value in replacements:
                    line = prefix + replacements[value] + raw[len(value):] + ending
        lines.append(line)
    return ''.join(lines).encode('utf-8')


def replace(path, before, after):
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix='.assets.yml.', delete=False) as output:
        temp = path.with_name(os.path.basename(output.name))
        try:
            output.write(after)
            os.chmod(temp, stat.S_IMODE(path.stat().st_mode))
            output.flush()
            os.fsync(output.fileno())
            output.close()
            if path.is_symlink() or path.read_bytes() != before:
                raise RuntimeError('同步素材路径时清单发生改变：' + str(path))
            replace_file(temp, path)
            sync_directory(path.parent)
        finally:
            output.close()
            temp.unlink(missing_ok=True)
