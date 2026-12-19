import hashlib
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
import zipfile

from photo_curator_zip import PRODUCT, SOURCE, pack


class PackageTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.repo = Path(self.tmp.name) / 'repo'
        self.skill = self.repo / SOURCE
        (self.skill / 'references').mkdir(parents=True)
        (self.skill / 'scripts').mkdir()
        self.output = Path(self.tmp.name) / 'skill.zip'
        self.git('init', '-q')
        self.git('config', 'user.name', 'QA')
        self.git('config', 'user.email', 'qa@example.invalid')
        (self.repo / 'LICENSE').write_text('fixture license')
        (self.skill / 'SKILL.md').write_text(f'---\nname: {PRODUCT}\ndescription: Test fixture\n---\nHello')
        (self.skill / 'scripts' / 'run.py').write_bytes(b'print(2)')
        self.runtime = self.skill / 'references' / 'runtime.sha256'
        workspace = b"MODULES = ('run.py','workspace.py')\nASSETS = ()\n"
        (self.skill/'scripts'/'workspace.py').write_bytes(workspace)
        line = (hashlib.sha256(b'print(2)').hexdigest() + '  scripts/run.py\n'
                + hashlib.sha256(workspace).hexdigest() + '  scripts/workspace.py\n')
        revision = hashlib.sha256(b'print(2)' + workspace).hexdigest()
        self.runtime.write_text('# App revision ' + revision + '\n' + line)
        self.commit()
    def git(self, *args):
        return subprocess.check_output(['git','-C',str(self.repo),*args]).decode().strip()
    def commit(self):
        self.git('add','-A')
        self.git('commit','-qm','fixture')
        self.sha = self.git('rev-parse','HEAD')
    def build(self):
        return pack(self.repo, self.sha, self.output)
    def test_reproducible_snapshot_ignores_local_files_and_uses_git_revision(self):
        first = self.build()
        self.output.unlink()
        (self.skill/'noise.txt').write_text('untracked')
        (self.skill/'SKILL.md').write_text('dirty')
        self.assertEqual(first, self.build())
        with zipfile.ZipFile(self.output) as z:
            self.assertEqual(5, len(z.namelist()))
            self.assertIsNone(z.testzip())
            self.assertEqual(b'fixture license', z.read(PRODUCT+'/LICENSE'))
            self.assertTrue(z.read(PRODUCT+'/SKILL.md').endswith(b'Hello'))
    def test_wrong_manifest_fails_without_touching_output(self):
        (self.skill/'scripts'/'run.py').write_bytes(b'changed')
        self.commit()
        self.output.write_bytes(b'existing')
        with self.assertRaises(ValueError): self.build()
        self.assertEqual(b'existing', self.output.read_bytes())
    def test_extra_manifest_rejected(self):
        (self.skill/'references'/'skill.MD').write_text('bad')
        self.commit()
        with self.assertRaises(ValueError): self.build()
    def test_symlink_rejected(self):
        os.symlink('../LICENSE', self.skill/'link')
        self.commit()
        with self.assertRaises(ValueError): self.build()
    def test_rejects_wrong_skill_name(self):
        (self.skill/'SKILL.md').write_text('---\nname: other\ndescription: hi\n---\nHi')
        self.commit()
        with self.assertRaises(ValueError): self.build()
    def test_rejects_unsafe_runtime_path(self):
        self.runtime.write_text(self.runtime.read_text().replace('scripts/run.py','../private'))
        self.commit()
        with self.assertRaises(ValueError): self.build()
    def test_new_runtime_file_must_be_manifested(self):
        (self.skill/'scripts'/'new.py').write_text('new')
        self.commit()
        with self.assertRaises(ValueError): self.build()

    def test_different_output_is_never_overwritten(self):
        self.output.write_bytes(b'previous')
        with self.assertRaisesRegex(ValueError,'different content'): self.build()
        self.assertEqual(b'previous', self.output.read_bytes())

    def test_stale_app_revision_rejected(self):
        self.runtime.write_text('# App revision ' + '0'*64 + '\n' + self.runtime.read_text().split('\n',1)[1])
        self.commit()
        with self.assertRaisesRegex(ValueError,'revision mismatch'): self.build()

    def test_removed_example_does_not_repackage_previous_bytes(self):
        self.git('rm','-qr','examples')
        self.commit()
        with self.assertRaises(ValueError): self.build()

    def test_moving_example_requires_an_explicit_route(self):
        self.git('mv','examples/is-photo-curator','examples/renamed')
        self.commit()
        with self.assertRaises(ValueError): self.build()

    def test_casefolded_directory_collision_is_rejected(self):
        original = subprocess.check_output
        def tree_command(args, **kw):
            output = original(args, **kw)
            if 'ls-tree' in args:
                row = next(r for r in output.split(b'\0') if b'/references/runtime.sha256' in r)
                return output + row.replace(b'/references/runtime.sha256',b'/References/Test.txt') + b'\0'
            return output
        from unittest.mock import patch
        with patch('photo_curator_zip.subprocess.check_output', side_effect=tree_command):
            with self.assertRaisesRegex(ValueError,'collide'):
                self.build()

    def test_duplicate_frontmatter_key_rejected(self):
        manifest=self.skill/'SKILL.md'
        manifest.write_text(f'---\nname: {PRODUCT}\nname: {PRODUCT}\ndescription: test\n---\nHi')
        self.commit()
        with self.assertRaisesRegex(ValueError,'Duplicate front-matter'):
            self.build()
