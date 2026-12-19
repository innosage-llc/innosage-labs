import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import labs_downloads as d
import test_photo_curator_zip as zip_test


def asset(name, body=b'bytes'):
    return dict(name=name, state='uploaded', size=len(body), digest='sha256:'+d.sha(body))


class FakeGitHub:
    def __init__(self, head):
        self.head = head
        self.items = []
        self.tags = {}
        self.writes = []

    def add(self, tag, source, *, draft=False, prerelease=False, body='', assets=()):
        r = dict(id=len(self.items)+1, tag_name=tag, target_commitish=source,
                 draft=draft, prerelease=prerelease, body=body, assets=list(assets))
        self.items.append(r)
        if not draft:
            self.tags[tag] = source
        return r

    def releases(self):
        return iter(self.items)

    def resolved(self, tag):
        return self.head if tag == 'main' else self.tags.get(tag)

    def call(self, path, *, body=None, method='GET'):
        if method != 'GET':
            self.writes.append((method, path))
        if path == '/releases' and method == 'POST':
            x = json.loads(body)
            return self.add(x['tag_name'], x['target_commitish'], draft=True, body=x['body'])
        if path.startswith('/git/ref/tags/'):
            return path.rsplit('/',1)[1] in self.tags or None
        if path.startswith('/releases/tags/'):
            tag = path.rsplit('/',1)[1]
            return next((r for r in self.items if r['tag_name']==tag and not r['draft']), None)
        if path == '/releases/latest':
            return next((r for r in reversed(self.items) if not r['draft'] and not r['prerelease']), None)
        r = self.items[int(path.rsplit('/',1)[1])-1]
        if method == 'PATCH':
            assert json.loads(body) == dict(draft=False, make_latest='true')
            r['draft'] = False
            self.tags[r['tag_name']] = r['target_commitish']
        return r

    def upload(self, rid, name, body):
        self.writes.append(('upload', name))
        self.items[rid-1]['assets'].append(asset(name,body))


class CatalogTest(unittest.TestCase):
    def setUp(self):
        fixture = zip_test.PackageTest()
        self.addCleanup(fixture.doCleanups)
        fixture.setUp()
        self.tmp, self.repo, self.skill = fixture.tmp, fixture.repo, fixture.skill
        self.git, self.fixture = fixture.git, fixture
        self.put('examples/ai-recorder/README.md', 'recorder base')
        self.put('examples/road-atlas/README.md', 'try Road Atlas')
        self.base = self.commit()
        self.api = FakeGitHub(self.base)
        self.rec = self.recorder(self.base, 5)

    def put(self, path, contents):
        p=self.repo/path
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(contents)

    def commit(self):
        self.fixture.commit()
        head = self.fixture.sha
        self.git('update-ref','refs/remotes/origin/main',head)
        if hasattr(self, 'api'):
            self.api.head = head
        return head

    def recorder(self, commit, build):
        return self.api.add(f'recorder-v0.1.9-b{build}-{commit[:12]}', commit, prerelease=True,
                            assets=[asset(name) for name, _ in d.RECORDER_ASSETS])

    def plan(self):
        with tempfile.TemporaryDirectory(dir=self.tmp.name) as directory:
            return d.plan(self.api,self.repo,self.base, Path(directory))

    def start(self):
        x = self.plan()
        d.publish(self.api,x)
        return x[0]

    def test_first_release_with_recorder_links_not_copies_and_no_repeated_release(self):
        candidate = self.plan()
        self.assertEqual({d.SKILL,d.MANIFEST}, set(candidate[4]))
        m=json.loads(candidate[4][d.MANIFEST])
        self.assertEqual(self.base,m['recorder']['source'])
        self.assertEqual(4,len(m['recorder']['assets']))
        self.assertEqual(self.rec['tag_name'],m['recorder']['tag'])
        self.assertEqual('road-atlas',m['examples'][0]['id'])
        self.assertFalse(self.api.writes)
        d.publish(self.api,candidate)
        n=len(self.api.writes)
        self.assertIsNone(self.plan())
        self.assertEqual(n,len(self.api.writes))

    def test_scan_first_parent_skips_unrelated_and_processes_every_curator_commit(self):
        self.start()
        self.put('unrelated', 'hello')
        self.commit()
        self.assertIsNone(self.plan())
        self.put('examples/is-photo-curator/README.md','change 1')
        one=self.commit()
        self.put('examples/is-photo-curator/README.md','change 2')
        two=self.commit()
        candidate=self.plan()
        self.assertEqual(one,candidate[1])
        self.assertIn(d.SKILL,candidate[4])
        d.publish(self.api,candidate)
        self.assertEqual(two,self.plan()[1])

    def test_recorder_only_waits_then_links_current_build_and_previous_curator(self):
        original=self.start()
        self.put('examples/ai-recorder/README.md','new recorder')
        head=self.commit()
        self.assertIsNone(self.plan())
        rec=self.recorder(head,6)
        candidate=self.plan()
        self.assertEqual({d.MANIFEST},set(candidate[4]))
        m=json.loads(candidate[4][d.MANIFEST])
        self.assertEqual(rec['tag_name'], m['recorder']['tag'])
        self.assertEqual(original,m['photo_curator']['tag'])
        d.publish(self.api,candidate)

    def test_both_changes_get_curator_now_and_recorder_refresh_after_signed_build(self):
        self.start()
        self.put('examples/ai-recorder/README.md','new recorder')
        self.put('examples/is-photo-curator/README.md','new curator')
        head=self.commit()
        first=self.plan()
        m=json.loads(first[4][d.MANIFEST])
        self.assertEqual(self.base, m['recorder']['source'])
        self.assertIn('last verified build', m['recorder']['status'])
        self.assertEqual(head, m['photo_curator']['source'])
        d.publish(self.api,first)
        self.assertIsNone(self.plan())
        self.recorder(head,6)
        refresh=self.plan()
        self.assertEqual(head,refresh[1])
        self.assertNotEqual(first[0],refresh[0])
        self.assertEqual({d.MANIFEST}, set(refresh[4]))
        m=json.loads(refresh[4][d.MANIFEST])
        self.assertEqual(head, m['recorder']['source'])
        self.assertEqual(first[0],m['photo_curator']['tag'])
        d.publish(self.api,refresh)

    def test_missing_recorder_assets_stop_all_publication(self):
        self.rec['assets'].pop()
        with self.assertRaisesRegex(ValueError,'Recorder asset set'):
            self.plan()
        self.assertFalse(self.api.writes)

    def test_provenance_mismatch_stops_all_publication(self):
        self.api.tags[self.rec['tag_name']] = 'e'*40
        with self.assertRaisesRegex(ValueError,'does not match release commit'):
            self.plan()
        self.assertFalse(self.api.writes)

    def test_swapped_prior_curator_zip_cannot_be_carried(self):
        orig=self.start()
        previous=self.api.call('/releases/tags/'+orig)
        next(a for a in previous['assets'] if a['name']==d.SKILL)['digest']='sha256:'+'e'*64
        self.put('examples/ai-recorder/README.md','new recorder')
        self.recorder(self.commit(),6)
        with self.assertRaisesRegex(ValueError,'differs from catalog receipt'):
            self.plan()

    def test_draft_retry_only_uploads_missing_asset(self):
        tag,commit,_,body,files,_=self.plan()
        self.api.add(tag,commit,draft=True,body=body,assets=[asset(d.SKILL,files[d.SKILL])])
        d.publish(self.api,self.plan())
        self.assertEqual([('upload',d.MANIFEST),('PATCH','/releases/2')],self.api.writes)

    def test_mismatched_draft_is_not_modified(self):
        tag,commit,_,body,files,_=self.plan()
        self.api.add(tag,commit,draft=True,body=body,assets=[asset(d.SKILL)])
        with self.assertRaisesRegex(ValueError,'assets differ'):
            d.publish(self.api,self.plan())
        self.assertFalse(self.api.writes)

    def test_duplicate_assets_are_rejected(self):
        self.rec['assets'].append(self.rec['assets'][0])
        with self.assertRaisesRegex(ValueError,'Duplicate release asset'): self.plan()

    def test_main_drift_prevents_write(self):
        candidate=self.plan()
        self.api.head='f'*40
        with self.assertRaisesRegex(ValueError,'main moved'):
            d.publish(self.api,candidate)
        self.assertFalse(self.api.writes)

    def test_ref_collision_is_not_overwritten(self):
        candidate=self.plan()
        self.api.tags[candidate[0]]=self.base
        with self.assertRaisesRegex(ValueError,'Existing GitHub tag'):
            d.publish(self.api,candidate)
        self.assertFalse(self.api.writes)

    def test_no_credential_path_can_publish_on_pr_ref(self):
        with patch.object(d.sys, 'argv', ['x','--repo',str(self.repo),'--baseline',self.base,'--publish']), \
             patch.dict(d.os.environ, {'LABS_RELEASE_GITHUB_TOKEN':'fake','CI_PIPELINE_SOURCE':'api'}, clear=True):
            with self.assertRaisesRegex(ValueError,'limited to trusted scheduled GitLab main'):
                d.main()

    def test_unreleased_recorder_commit_does_not_block_later_curator(self):
        self.start()
        self.put('examples/ai-recorder/README.md','delayed Recorder')
        self.commit()
        self.put('examples/is-photo-curator/README.md','new curator')
        head=self.commit()
        x=self.plan()
        self.assertEqual(head,x[1])
        self.assertIn('last verified build',x[3])
        self.assertIn(d.SKILL,x[4])

    def test_compatible_newer_recorder_cannot_change_a_pending_draft(self):
        tag,commit,_,body,files,_=self.plan()
        self.api.add(tag,commit,draft=True,body=body,assets=[asset(d.SKILL,files[d.SKILL])])
        self.recorder(commit,6)
        candidate=self.plan()
        self.assertEqual(tag,candidate[0])
        self.assertEqual(files,candidate[4])
        d.publish(self.api,candidate)
        refreshed=self.plan()
        self.assertTrue(refreshed[0].endswith('-r6'))
        self.assertEqual({d.MANIFEST},set(refreshed[4]))

    def test_recorder_mutated_after_draft_is_real_conflict(self):
        tag,commit,_,body,files,_=self.plan()
        self.api.add(tag,commit,draft=True,body=body,assets=[asset(d.SKILL,files[d.SKILL])])
        self.rec['assets'][0]['digest']='sha256:'+'e'*64
        with self.assertRaisesRegex(ValueError,'Draft provenance'):
            self.plan()
        self.assertFalse(self.api.writes)

    def test_draft_staged_before_main_advances_remains_publishable_then_pending_curator_runs(self):
        tag,commit,_,body,files,_=self.plan()
        self.api.add(tag,commit,draft=True,body=body,assets=[asset(d.SKILL,files[d.SKILL])])
        self.put('examples/is-photo-curator/README.md','next edit')
        next_head=self.commit()
        old=self.plan()
        self.assertEqual(commit,old[1])
        self.assertEqual(next_head,old[2])
        d.publish(self.api,old)
        self.assertEqual(next_head,self.plan()[1])

    def test_prefetch_uses_one_fixed_origin_operation_only_for_packaging(self):
        self.git('remote','add','origin',f'https://github.com/{d.REPO}.git')
        import subprocess
        original=subprocess.run
        fetched=[]
        def capture(args, **kw):
            if 'fetch' in args:
                fetched.append((args,kw))
                return None
            return original(args,**kw)
        with patch('labs_downloads.subprocess.run', side_effect=capture):
            with tempfile.TemporaryDirectory() as folder:
                x=d.plan(self.api,self.repo,self.base,Path(folder),prefetch=True)
            self.assertEqual(1,len(fetched))
            args,kwargs=fetched[0]
            self.assertIn('--stdin',args)
            self.assertNotIn('LABS_RELEASE_GITHUB_TOKEN',kwargs['env'])
            self.assertEqual(5,len(kwargs['input'].splitlines()))
        d.publish(self.api,x)
        self.put('examples/ai-recorder/README.md','new release')
        self.recorder(self.commit(),6)
        with patch('labs_downloads.prefetch_skill') as run:
            with tempfile.TemporaryDirectory() as folder:
                d.plan(self.api,self.repo,self.base,Path(folder),prefetch=True)
            run.assert_not_called()
