"""Exercise the guide's URL rule, request and installer arguments as data, offline."""
import hashlib
import json
import re
import shlex
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REPO = 'innosage-llc/innosage-labs'
SKILL = 'examples/agent-workbench/.agents/skills/agent-workbench'
RAW = f'https://raw.githubusercontent.com/{REPO}/'
API = f'https://api.github.com/repos/{REPO}/git/ref/heads/'


def installer_args(guide, url, responses):
    # Read the templates verbatim. Never evaluate shell commands from a document.
    source, lookup, command = (re.findall(r'^' + prefix + r' (.+)$', guide, re.M)[0]
                               for prefix in ('Source:', 'Branch:', 'Install:'))
    match = re.fullmatch(source, url)
    if not match:
        raise ValueError('unexpected guide URL')
    ref = match['ref']
    sha = ref
    if not re.fullmatch('[0-9a-f]{40}', ref):
        response = responses.get(lookup.replace('{ref}', ref))
        if not response or response['ref'] != 'refs/heads/' + ref or response['object']['type'] != 'commit':
            raise ValueError('unresolved branch')
        sha = response['object']['sha']
    if not re.fullmatch('[0-9a-f]{40}', sha):
        raise ValueError('missing or invalid revision')
    return shlex.split(command.replace('$SHA', sha))


def check_guide(test):
    fixture = json.loads((ROOT / 'fixtures/install.json').read_text())
    for file, prompts in [('README.md', fixture['prompts']), ('../README.md', fixture['prompts'][:1])]:
        doc = (ROOT / file).read_text()
        if file == '../README.md':
            doc = doc.split('## Agent Workbench\n', 1)[1].split('\n## ', 1)[0]
        test.assertEqual(re.findall(r'^~~~text\n(.*?)\n~~~$', doc, re.M | re.S), prompts, file)
        test.assertIn('$agent-workbench', doc)
        test.assertNotRegex(doc, r'\$skill-installer|\$CODEX_HOME|/tree/\S+/.agents/skills/agent-workbench')
    guide = (ROOT / 'llm.txt').read_text()
    test.assertEqual(guide, (ROOT / 'llms.txt').read_text())
    test.assertIn('Do not overwrite', guide)
    test.assertIn('Do not launch', guide)
    test.assertIn('$agent-workbench', guide)
    responses = {API + ref: {'ref': 'refs/heads/' + ref, 'object': {'type': 'commit', 'sha': sha}}
                 for ref, sha in fixture['refs'].items()}
    suffix = '/examples/agent-workbench/llm.txt'
    pin = fixture['candidate']
    for ref, sha in {**fixture['refs'], pin: pin}.items():
        for path in (suffix, suffix.replace('llm.', 'llms.')):
            args = installer_args(guide, RAW + ref + path, responses)
            test.assertEqual(args, ['python3', '$INSTALLER', '--repo', REPO, '--ref', sha,
                                    '--path', SKILL, '--method', 'download'])
    for url in ([RAW + ref + suffix for ref in fixture['invalid']] +
                [RAW.replace('innosage-llc', 'other') + pin + suffix, RAW + pin + suffix + '?ref=main']):
        with test.assertRaises(ValueError, msg=url):
            installer_args(guide, url, responses)
    for ref, kind, sha in [('other', 'commit', pin), ('main', 'tag', pin), ('main', 'commit', 'short')]:
        invalid = {'ref': 'refs/heads/' + ref, 'object': {'type': kind, 'sha': sha}}
        test.assertRaises(ValueError, installer_args, guide, RAW + 'main' + suffix, {API + 'main': invalid})

    # The published verification list must cover exactly the portable tree, byte for byte.
    package = ROOT.parents[1] / SKILL
    checksums = re.findall(r'^([a-f0-9]{64})  (\S+)$', guide, re.M)
    test.assertTrue(checksums)
    actual = []
    for entry in sorted(package.rglob('*')):
        test.assertFalse(entry.is_symlink())
        if entry.is_file():
            test.assertGreater(entry.stat().st_size, 0)
            actual.append((hashlib.sha256(entry.read_bytes()).hexdigest(), entry.relative_to(package).as_posix()))
    test.assertEqual(checksums, actual)
