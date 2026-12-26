"""Refresh the published checksums and the Photo Curator spelling of the guide."""
import hashlib
from pathlib import Path

root = Path(__file__).resolve().parents[1]
package = root / '.agents/skills/agent-workbench'
guide = root / 'llm.txt'
header, marker, _ = guide.read_text().partition('## SHA-256\n')
if not marker or not (package / 'SKILL.md').is_file():
    raise SystemExit('Missing guide marker or skill')
lines = []
for file in sorted(package.rglob('*')):
    if file.is_symlink():
        raise SystemExit(f'Unexpected link: {file}')
    if file.is_file():
        lines.append(f'{hashlib.sha256(file.read_bytes()).hexdigest()}  {file.relative_to(package).as_posix()}\n')
guide.write_text(header + marker + ''.join(lines))
(root / 'llms.txt').write_bytes(guide.read_bytes())
