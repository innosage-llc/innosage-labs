"""Verify runtime.sha256 integrity, workspace manifests, SKILL.md menu, and setup.sh lifecycle."""
import hashlib
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

EXAMPLE_DIR = Path(__file__).resolve().parents[1]
SKILL_DIR = EXAMPLE_DIR / 'skill' / 'is-photo-curator'


class TestV2SetupAndManifest(unittest.TestCase):
    def test_runtime_sha256_matches_all_assets_and_scripts(self):
        manifest = SKILL_DIR / 'references' / 'runtime.sha256'
        self.assertTrue(manifest.is_file())
        recorded = {}
        for line in manifest.read_text(encoding='utf-8').splitlines():
            if not line.strip():
                continue
            digest, rel = line.split('  ', 1)
            recorded[rel] = digest

        actual = {}
        for folder in ('assets', 'scripts'):
            for path in sorted((SKILL_DIR / folder).iterdir()):
                if path.is_file():
                    rel = f'{folder}/{path.name}'
                    actual[rel] = hashlib.sha256(path.read_bytes()).hexdigest()

        self.assertEqual(set(recorded), set(actual), 'runtime.sha256 file list drifted from assets/ and scripts/')
        for rel, digest in actual.items():
            self.assertEqual(recorded[rel], digest, f'SHA-256 mismatch for {rel}')

    def test_workspace_modules_and_assets_clean_of_v1_legacy(self):
        sys.path.insert(0, str(SKILL_DIR / 'scripts'))
        try:
            import workspace
            for name in workspace.MODULES:
                self.assertTrue((SKILL_DIR / 'scripts' / name).is_file(), f'Missing script {name}')
            for name in workspace.ASSETS:
                self.assertTrue((SKILL_DIR / 'assets' / name).is_file(), f'Missing asset {name}')
            # Legacy v1 split/locking modules must NOT exist in v2
            self.assertNotIn('video-review.js', workspace.ASSETS)
            self.assertNotIn('review_v2.html', workspace.ASSETS)
            self.assertNotIn('reconcile.py', workspace.MODULES)
            self.assertNotIn('recover.py', workspace.MODULES)
            self.assertEqual(set(workspace.MENU), {'1'})
            self.assertEqual(set(workspace.LAUNCHERS), {'选片台'})
        finally:
            if str(SKILL_DIR / 'scripts') in sys.path:
                sys.path.remove(str(SKILL_DIR / 'scripts'))
            for k in list(sys.modules):
                if k in ('workspace', 'platform_io', 'journal', 'curation_control', 'curation_diagnostics'):
                    sys.modules.pop(k, None)

    def test_windows_launcher_command_parity(self):
        script = (SKILL_DIR / 'scripts' / 'launch-windows.ps1').read_text()
        actions = set(re.findall(r"'([a-z-]+)'", re.search(r'ValidateSet[(](.*?)[)]', script)[1]))
        help_text = subprocess.check_output([sys.executable, '-B', str(SKILL_DIR / 'scripts' / 'workspace.py'),
                                             '--help'], text=True)
        self.assertEqual(actions, set(re.search(r'[{]([a-z,-]+)[}]', help_text)[1].split(',')))
        self.assertIn("'live-moments','open','start') -and $Extra", script)
        self.assertIn("'start','open','video-review') -and $NoOpen", script)
        self.assertIn('if (-not $Setup)', script)

    def test_skill_md_bilingual_single_analysis_menu(self):
        text = (SKILL_DIR / 'SKILL.md').read_text(encoding='utf-8')
        self.assertIn('name: is-photo-curator\n', text)
        self.assertNotIn('| **2.', text)
        self.assertNotIn('--menu 2', text)
        for zh in ('1. 智能筛选文件夹（默认）', '3. 仅打开工作台', '4. 功能与验证情况', '5. 更新 Skill / 查看版本'):
            self.assertIn(zh, text)
        for en in ('1. Smart folder review (Default)', '3. Open workbench only', '4. Features and test status', '5. Update skill / check version'):
            self.assertIn(en, text)
        self.assertNotIn('事件整理 Beta', text)

    def test_setup_sh_install_upgrade_from_v1_reuse_and_tamper_detection(self):
        with tempfile.TemporaryDirectory(prefix='pc-v2-setup-') as tmp:
            repo = Path(tmp) / 'repo'
            ex = repo / 'examples' / 'is-photo-curator-v2.1'
            shutil.copytree(EXAMPLE_DIR, ex, ignore=shutil.ignore_patterns('__pycache__', '*.pyc'))
            subprocess.run(['git', 'init', '-q', str(repo)], check=True)
            subprocess.run(['git', '-C', str(repo), 'config', 'user.email', 'test@example.com'], check=True)
            subprocess.run(['git', '-C', str(repo), 'config', 'user.name', 'Test'], check=True)
            subprocess.run(['git', '-C', str(repo), 'add', '.'], check=True)
            subprocess.run(['git', '-C', str(repo), 'commit', '-q', '-m', 'init'], check=True)
            rev = subprocess.check_output(['git', '-C', str(repo), 'rev-parse', 'HEAD'], text=True).strip()

            skills_dir = Path(tmp) / 'skills'
            target = skills_dir / 'is-photo-curator'
            setup = ex / 'setup.sh'

            # 0. Simulate an existing managed v1 install at ~/.agents/skills/is-photo-curator
            target.mkdir(parents=True)
            (target / 'SKILL.md').write_text('---\nname: is-photo-curator\n---\nv1 legacy\n', encoding='utf-8')
            v1_blob = subprocess.check_output(
                ['git', 'hash-object', '--no-filters', str(target / 'SKILL.md')], text=True,
            ).strip()
            v1_hash = subprocess.check_output(
                ['git', 'hash-object', '--stdin'],
                input=b'./SKILL.md\x00' + v1_blob.encode('ascii') + b'\n',
            ).decode('ascii').strip()
            (target / '.innosage-labs-revision').write_text('0' * 40 + '\n' + v1_hash + '\n', encoding='utf-8')

            # 1. Plan upgrades managed v1 in place to v2 canonical skill
            plan_out = subprocess.check_output(
                ['bash', str(setup), '--plan', '--revision', rev, '--skills-dir', str(skills_dir)],
                text=True,
            )
            self.assertIn('Action: update', plan_out)
            token = re.search(r'PLAN ([0-9a-f]{40})', plan_out).group(1)

            # 2. Execute upgrade
            env = dict(os.environ, LC_ALL='zh_CN.UTF-8')
            install_out = subprocess.check_output(
                ['bash', str(setup), '--revision', rev, '--expect-plan', token, '--skills-dir', str(skills_dir)],
                text=True, env=env,
            )
            self.assertIn('Verified', install_out)
            self.assertIn('1. 智能筛选文件夹（默认）', install_out)
            self.assertTrue((target / 'SKILL.md').is_file())
            self.assertTrue((target / 'assets' / 'workbench.html').is_file())

            # 3. Re-plan reports reuse
            reuse_out = subprocess.check_output(
                ['bash', str(setup), '--plan', '--revision', rev, '--skills-dir', str(skills_dir)],
                text=True,
            )
            self.assertIn('Action: reuse', reuse_out)

            # 4. Local edit is caught and blocked
            (target / 'SKILL.md').write_text('tampered\n', encoding='utf-8')
            res = subprocess.run(
                ['bash', str(setup), '--plan', '--revision', rev, '--skills-dir', str(skills_dir)],
                capture_output=True, text=True,
            )
            self.assertNotEqual(res.returncode, 0)
            self.assertIn('local changes', res.stderr)

    def test_setup_sh_managed_upgrade_between_v2_and_v2_1(self):
        v2_dir = EXAMPLE_DIR.parent / 'is-photo-curator-v2'
        if not (v2_dir / 'setup.sh').is_file():
            self.skipTest('Sibling is-photo-curator-v2 example not present')
        with tempfile.TemporaryDirectory(prefix='pc-v2-v21-switch-') as tmp:
            repo = Path(tmp) / 'repo'
            ex_v2 = repo / 'examples' / 'is-photo-curator-v2'
            ex_v21 = repo / 'examples' / 'is-photo-curator-v2.1'
            shutil.copytree(v2_dir, ex_v2, ignore=shutil.ignore_patterns('__pycache__', '*.pyc'))
            shutil.copytree(EXAMPLE_DIR, ex_v21, ignore=shutil.ignore_patterns('__pycache__', '*.pyc'))
            subprocess.run(['git', 'init', '-q', str(repo)], check=True)
            subprocess.run(['git', '-C', str(repo), 'config', 'user.email', 'test@example.com'], check=True)
            subprocess.run(['git', '-C', str(repo), 'config', 'user.name', 'Test'], check=True)
            subprocess.run(['git', '-C', str(repo), 'add', '.'], check=True)
            subprocess.run(['git', '-C', str(repo), 'commit', '-q', '-m', 'init'], check=True)
            rev = subprocess.check_output(['git', '-C', str(repo), 'rev-parse', 'HEAD'], text=True).strip()

            skills_dir = Path(tmp) / 'skills'
            target = skills_dir / 'is-photo-curator'

            def run_setup(setup_script, expected_action):
                plan_out = subprocess.check_output(
                    ['bash', str(setup_script), '--plan', '--revision', rev, '--skills-dir', str(skills_dir)],
                    text=True,
                )
                self.assertIn(f'Action: {expected_action}', plan_out)
                token = re.search(r'PLAN ([0-9a-f]{40})', plan_out).group(1)
                return subprocess.check_output(
                    ['bash', str(setup_script), '--revision', rev, '--expect-plan', token, '--skills-dir', str(skills_dir)],
                    text=True,
                )

            # 1. Fresh install from v2
            out_v2 = run_setup(ex_v2 / 'setup.sh', 'install')
            self.assertIn('Verified', out_v2)
            self.assertIn('.photo-curator-v2/', (target / 'SKILL.md').read_text(encoding='utf-8'))

            # 2. Managed upgrade in place from v2 -> v2.1 (no tamper error)
            out_v21 = run_setup(ex_v21 / 'setup.sh', 'update')
            self.assertIn('Verified', out_v21)
            self.assertIn('.photo-curator/v2.1/', (target / 'SKILL.md').read_text(encoding='utf-8'))

            # 3. Managed switch back from v2.1 -> v2 (no tamper error)
            out_back = run_setup(ex_v2 / 'setup.sh', 'update')
            self.assertIn('Verified', out_back)
            self.assertIn('.photo-curator-v2/', (target / 'SKILL.md').read_text(encoding='utf-8'))


if __name__ == '__main__':
    unittest.main()
