"""Plan and publish a single exact, ordered Labs downloads release."""
import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import quote
from urllib.request import HTTPRedirectHandler, Request, build_opener

from photo_curator_zip import COUNT_LIMIT, PRODUCT, SOURCE, git, pack, require, sha

REPO = 'innosage-llc/innosage-labs'
SKILL = 'is-photo-curator.zip'
MANIFEST = 'labs-downloads.json'
CURATOR = ('examples/is-photo-curator', 'LICENSE')
RECORDER = ('examples/ai-recorder', 'scripts/recorder-gate')
RECORDER_TAG = re.compile(r'recorder-v[0-9]+(?:\.[0-9]+)+-b([1-9][0-9]*)-([0-9a-f]{12})')
RECORDER_ASSETS = (
    ('ai-recorder-release-arm64.apk', 'Android APK (arm64)'),
    ('ai-recorder-preview-arm64.apk', 'Android Preview APK (arm64)'),
    ('ai-recorder-web.zip', 'Web ZIP'),
    ('SHA256SUMS', 'Checksums'),
)
CATALOG_TAG = re.compile(r'labs-downloads-([0-9a-f]{40})-r([1-9][0-9]*)')
OID = re.compile(r'[0-9a-f]{40}')
DIGEST = re.compile(r'sha256:[0-9a-f]{64}')


class Hold(RuntimeError):
    """Expected product build not yet available; wait and retry without a release."""


def data(obj):
    return (json.dumps(obj, ensure_ascii=False, sort_keys=True, indent=2) + '\n').encode()


def git_env():
    # GitHub write authorization never enters public source Git commands.
    return {'PATH': os.defpath, 'HOME': '/nonexistent', 'GIT_CONFIG_NOSYSTEM': '1',
            'GIT_CONFIG_GLOBAL': '/dev/null', 'GIT_TERMINAL_PROMPT': '0'}


def local(repo, *args):
    return subprocess.check_output(['git', '--no-replace-objects', '-C', str(repo), *args],
                                        env=git_env(), timeout=120).decode().strip()


def changed(repo, before, after, paths):
    return bool(local(repo, 'diff', '--no-renames', '--name-only', before, after, '--', *paths))


def select(repo, head, baseline, cursor):
    require(OID.fullmatch(head) and OID.fullmatch(baseline), 'Need exact source commits')
    history = local(repo, 'rev-list', '--first-parent', head).splitlines()
    require(baseline in history and (cursor is None or cursor in history),
            'Baseline or preceding catalog is not on GitHub main first-parent history')
    if cursor is None:
        # First release also ships the approved current bootstrap, not all old history.
        return baseline
    require(history.index(cursor) <= history.index(baseline), 'Catalog predates bootstrap')
    for commit in reversed(history[:history.index(cursor)]):
        if changed(repo, commit+'^1', commit, CURATOR):
            return commit
    return None


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kw):
        return None


class GitHub:
    def __init__(self, token=''):
        self.token = token
        self.opener = build_opener(NoRedirect())

    def call(self, path, *, body=None, method='GET', upload=False):
        host = 'uploads.github.com' if upload else 'api.github.com'
        headers = {'Accept': 'application/vnd.github+json',
                   'X-GitHub-Api-Version': '2022-11-28',
                   'User-Agent': 'innosage-labs-downloads'}
        if self.token:
            headers['Authorization'] = 'Bearer '+self.token
        if body is not None:
            headers['Content-Type'] = 'application/octet-stream' if upload else 'application/json'
        req = Request('https://'+host+'/repos/'+REPO+path, data=body, headers=headers, method=method)
        try:
            with self.opener.open(req, timeout=60) as r:
                return json.load(r)
        except HTTPError as e:
            # Never echo remote diagnostics that could include URLs or sensitive data.
            if e.code == 404 and method == 'GET':
                return None
            raise RuntimeError(f'GitHub {method} failed: HTTP {e.code}') from None

    def releases(self):
        for page in range(1, 21):
            batch = self.call(f'/releases?per_page=100&page={page}')
            require(isinstance(batch, list), 'Cannot enumerate GitHub releases')
            yield from batch
            if len(batch) < 100:
                return
        raise RuntimeError('Release history exceeds scan budget')

    def resolved(self, tag):
        response = self.call('/commits/'+quote(tag, safe=''))
        return response and response['sha']

    def upload(self, rid, name, body):
        return self.call(f'/releases/{int(rid)}/assets?name='+quote(name, safe=''),
                         body=body, method='POST', upload=True)


def asset_set(release):
    assets = {}
    for a in release['assets']:
        name = a['name']
        require(name not in assets, 'Duplicate release asset name')
        require(a['state'] == 'uploaded' and DIGEST.fullmatch(a.get('digest') or '')
                and type(a['size']) is int and a['size'] > 0,
                'Missing or unverified asset: '+name)
        assets[name] = {'name': name, 'bytes': a['size'], 'sha256': a['digest'][7:]}
    return assets


def recorder_product(api, releases, repo, commit, *, pinned_tag=None):
    history = set(local(repo, 'rev-list', '--first-parent', commit).splitlines())
    candidates = [(m, r) for r in releases if not r['draft'] and r['prerelease']
                  if (m := RECORDER_TAG.fullmatch(r['tag_name']))]
    for match, r in sorted(candidates, key=lambda pair: int(pair[0][1]), reverse=True):
        tag, source = r['tag_name'], r['target_commitish']
        if pinned_tag and tag != pinned_tag:
            continue
        require(OID.fullmatch(source) and source.startswith(match[2]), 'Invalid Recorder provenance')
        if source not in history:
            continue
        require(api.resolved(tag) == source, 'Recorder GitHub tag does not match release commit')
        assets = asset_set(r)
        require(set(assets) == {name for name, _ in RECORDER_ASSETS}, 'Incomplete or unexpected Recorder asset set')
        status = ('Preview · last verified build' if changed(repo, source, commit, RECORDER)
                  else 'Preview')
        return product('AI Recorder', status, tag, source,
                       [{**assets[name], 'label': label} for name, label in RECORDER_ASSETS])
    if pinned_tag:
        raise ValueError('Pinned draft Recorder release no longer resolves')
    raise Hold('No eligible verified Recorder release exists at this source revision')


def product(title, status, tag, source, assets):
    return {'title': title, 'status': status, 'tag': tag, 'source': source,
            'assets': [{**a, 'url': f'https://github.com/{REPO}/releases/download/{tag}/{a["name"]}'}
                       for a in assets]}


def prior_curator(api, previous, repo, selected):
    body = previous['body']
    marker = re.search(r'\n<!-- curator-origin:(labs-downloads-[0-9a-f]{40}-r[1-9][0-9]*) ([0-9a-f]{64}) ([1-9][0-9]*) -->\Z', body)
    require(marker is not None, 'Previous catalog does not identify its Photo Curator ZIP')
    tag = marker[1]
    source = CATALOG_TAG.fullmatch(tag)[1]
    require(source in local(repo, 'rev-list', '--first-parent', selected).splitlines() and
            not changed(repo, source, selected, CURATOR), 'Cannot carry forward changed Photo Curator')
    release = api.call('/releases/tags/'+tag)
    require(release and not release['draft'] and not release['prerelease']
            and release['target_commitish'] == source and api.resolved(tag) == source,
            'Prior Curator release provenance is missing or mismatched')
    assets = asset_set(release)
    require(set(assets) == {SKILL, MANIFEST} and assets[SKILL]['sha256'] == marker[2] and
            assets[SKILL]['bytes'] == int(marker[3]), 'Prior Curator ZIP missing or differs from catalog receipt')
    return product('Photo Curator', 'ChatGPT skill', tag, source,
                   [{**assets[SKILL], 'label': 'Download Skill ZIP'}])


SOURCE_TITLES = {
    'ai-cmo-workbench': 'AI CMO Workbench',
    'is-clean-my-mac': 'Clean My Mac',
    'is-penpot-studio': 'Penpot Studio',
    'tibo-reset-post-generator': 'Tibo Reset Post Generator',
}


def source_examples(repo, commit):
    folders = git(repo, 'ls-tree', '-d', '-z', '--name-only', commit+':examples').split(b'\0')[:-1]
    for raw in sorted(folders):
        slug = raw.decode()
        require(re.fullmatch('[a-z0-9][a-z0-9-]*', slug), 'Unexpected example path')
        if slug in ('ai-recorder', PRODUCT):
            continue
        prefix = f'https://github.com/{REPO}'
        path = f'examples/{slug}'
        yield {'id': slug, 'title': SOURCE_TITLES.get(slug, slug.replace('-', ' ').title()), 'status': 'Source / instructions',
               'url': f'{prefix}/tree/{commit}/{path}', 'source': commit}


def render(catalog, manifest_digest):
    commit = catalog['catalog_source']
    curator = catalog['photo_curator']
    download = curator['assets'][0]
    lines = [f'GitHub downloads and setup instructions for InnoSage Labs. Catalog source: `{commit[:12]}`.',
             '', '| Product | Downloads | Build |', '| --- | --- | --- |']
    for key in ('photo_curator', 'recorder'):
        p = catalog[key]
        links = ' · '.join(f'[{a["label"]}]({a["url"]})' for a in p['assets'])
        lines.append(f'| **{p["title"]}** ({p["status"]}) | {links} | `{p["source"][:12]}` |')
    lines += ['', 'For Photo Curator, choose **Plugins → Skills → Add → Upload from your computer** in ChatGPT, '
              'where skill uploads are enabled. Upload the skill ZIP, not GitHub’s automatic Source code ZIP.',
              '', '### Other examples', '']
    lines.extend(f'- [{e["title"]}]({e["url"]}) (source and instructions)' for e in catalog['examples'])
    lines += ['', f'[All examples and hosted projects](https://github.com/{REPO}/blob/{commit}/examples/README.md).',
              f'Build receipts and SHA-256 digests: `{MANIFEST}`.',
              f'<!-- recorder-origin:{catalog["recorder"]["tag"]} -->',
              f'<!-- catalog-digest:{manifest_digest} -->',
              f'<!-- curator-origin:{curator["tag"]} {download["sha256"]} {download["bytes"]} -->']
    return '\n'.join(lines)


def prefetch_skill(repo, commit):
    """Fetch selected immutable blobs in one public GitHub request on the CI clone."""
    require(local(repo, 'remote', 'get-url', 'origin') == f'https://github.com/{REPO}.git',
            'Bulk prefetch requires the canonical public GitHub origin')
    rows = git(repo, 'ls-tree', '-rz', commit, '--', SOURCE, 'LICENSE').split(b'\0')[:-1]
    require(1 <= len(rows) <= COUNT_LIMIT, 'Unexpected skill entry count')
    oids = set()
    for row in rows:
        mode, kind, oid = row.split(b'\t', 1)[0].split(b' ')
        require(mode in (b'100644', b'100755') and kind == b'blob'
                and OID.fullmatch(oid.decode('ascii')), 'Unsupported skill Git object')
        oids.add(oid)
    subprocess.run(['git', '--no-replace-objects', '-C', str(repo), 'fetch', '--quiet', '--stdin',
                    '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', 'origin'],
                   input=b'\n'.join(sorted(oids))+b'\n', env=git_env(), check=True, timeout=180)


def plan(api, repo, baseline, folder, *, prefetch=False):
    releases = list(api.releases())
    head = local(repo, 'rev-parse', 'refs/remotes/origin/main')
    history = local(repo, 'rev-list', '--first-parent', head).splitlines()
    published, drafts = [], []
    for r in releases:
        m = CATALOG_TAG.fullmatch(r['tag_name'])
        if m:
            require(m[1] in history and not r['prerelease'] and r['target_commitish'] == m[1],
                    'Existing catalog is not an exact main release')
            row = ((history.index(m[1]), -int(m[2])), m[1], r)
            (drafts if r['draft'] else published).append(row)
    require(len(drafts) <= 1, 'Multiple pending drafts require reconciliation')
    latest = min(published, key=lambda row: row[0]) if published else None
    previous_build = 0
    if latest:
        prev = latest[2]
        prev_assets = asset_set(prev)
        receipt = re.search(r'<!-- catalog-digest:([0-9a-f]{64}) -->', prev['body'])
        require(api.resolved(prev['tag_name']) == latest[1] and MANIFEST in prev_assets
                and receipt and receipt[1] == prev_assets[MANIFEST]['sha256'],
                'Latest prior catalog has invalid provenance')
        previous_build = -latest[0][1]
    selected = select(repo, head, baseline, latest and latest[1])
    pinned_tag = None
    if drafts:
        pending_key, commit, existing = drafts[0]
        if latest:
            require(pending_key < latest[0], 'Draft predates latest catalog')
        pinned = re.search(r'<!-- recorder-origin:(recorder-v[0-9.]+-b[1-9][0-9]*-[0-9a-f]{12}) -->',
                           existing['body'])
        require(pinned and RECORDER_TAG.fullmatch(pinned[1]), 'Draft does not have a valid Recorder pin')
        require(latest or commit == baseline, 'Initial draft does not match bootstrap')
        require(selected is None or history.index(commit) >= history.index(selected),
                'Draft would skip a pending Curator commit')
        pinned_tag = pinned[1]
    else:
        commit, existing = selected or head, None
    rebuild = commit == selected
    recorder = recorder_product(api, releases, repo, commit, pinned_tag=pinned_tag)
    recorder_build = int(RECORDER_TAG.fullmatch(recorder['tag'])[1])
    require(recorder_build >= previous_build, 'Previously verified Recorder build cannot be replaced with an older one')
    if not rebuild and recorder_build == previous_build:
        require(not existing, 'Draft does not extend a verified release')
        return None
    tag = f'labs-downloads-{commit}-r{recorder_build}'
    require(not existing or existing['tag_name'] == tag, 'Draft Recorder pin conflicts with tag')
    assets = {}
    if rebuild:
        if prefetch:
            prefetch_skill(repo, commit)
        receipt = pack(repo, commit, folder/SKILL)
        assets[SKILL] = (folder/SKILL).read_bytes()
        curator = product('Photo Curator', 'ChatGPT skill', tag, commit,
                          [dict(name=SKILL, label='Download Skill ZIP', bytes=receipt['bytes'],
                                sha256=receipt['sha256'])])
        curator['runtime_revision'] = receipt['runtime_revision']
    else:
        curator = prior_curator(api, latest[2], repo, commit)
    result = dict(schema=1, catalog_source=commit, photo_curator=curator, recorder=recorder,
                  examples=list(source_examples(repo, commit)))
    assets[MANIFEST] = data(result)
    body = render(result, sha(assets[MANIFEST]))
    require(not existing or existing['body'] == body, 'Draft provenance or asset bytes changed')
    return tag, commit, head, body, assets, ([existing] if existing else [])



def publish(api, payload):
    tag, commit, head, body, assets, found = payload
    require(api.resolved('main') == head, 'GitHub main moved during planning; retry against current head')
    if len(found) > 1:
        raise RuntimeError('Multiple matching releases')
    if found:
        draft = found[0]
    else:
        # Never use an existing tag without verifying its source; operator-created
        # tags are not appropriated even if they happen to point at this commit.
        require(api.call('/git/ref/tags/'+tag) is None, 'Existing GitHub tag needs operator reconciliation')
        draft = api.call('/releases', body=data(dict(tag_name=tag, target_commitish=commit,
                         name='InnoSage Labs Downloads · '+commit[:12], body=body,
                         draft=True, prerelease=False, make_latest='false')), method='POST')
    require(draft['draft'] and not draft['prerelease'] and draft['tag_name'] == tag and
            draft['target_commitish'] == commit and draft['body'] == body,
            'Publication conflict; refuse to modify release')
    # GitHub may reserve the tag after draft creation. If so, verify it, never move it.
    if api.call('/git/ref/tags/'+tag) is not None:
        require(api.resolved(tag) == commit, 'Draft GitHub tag differs from expected source')
    expected = {name: {'name': name, 'bytes': len(content), 'sha256': sha(content)}
                for name, content in assets.items()}
    uploaded = asset_set(draft)
    require(all(expected.get(name) == a for name, a in uploaded.items()), 'Existing draft assets differ')
    for name in sorted(expected.keys() - uploaded.keys()):
        api.upload(draft['id'], name, assets[name])
    checked = api.call('/releases/'+str(draft['id']))
    require(checked['draft'] and checked['body'] == body and checked['target_commitish'] == commit and
            checked['tag_name'] == tag and asset_set(checked) == expected,
            'Draft readback differs; do not publish')
    require(api.resolved('main') == head, 'GitHub main moved during staging; retry before publication')
    api.call('/releases/'+str(draft['id']), body=data(dict(draft=False, make_latest='true')), method='PATCH')
    latest = api.call('/releases/latest')
    require(latest and latest['tag_name'] == tag and latest['body'] == body and
            not latest['draft'] and not latest['prerelease'] and
            api.resolved(tag) == commit and asset_set(latest) == expected, 'Published receipt differs')
    return f'https://github.com/{REPO}/releases/tag/{tag}'


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--repo', type=Path, required=True)
    p.add_argument('--baseline', required=True)
    p.add_argument('--publish', action='store_true')
    p.add_argument('--prefetch', action='store_true', help='Bulk fetch when using a partial CI clone')
    args = p.parse_args()
    token = os.environ.pop('LABS_RELEASE_GITHUB_TOKEN', '') if args.publish else ''
    if args.publish:
        require(bool(token), 'Missing scoped GitHub release credential')
        require(os.getenv('CI_PIPELINE_SOURCE') == 'schedule'
                and os.getenv('CI_PROJECT_PATH') == 'innosage-ci/labs'
                and os.getenv('CI_COMMIT_BRANCH') == os.getenv('CI_DEFAULT_BRANCH') == 'main'
                and os.getenv('CI_COMMIT_REF_PROTECTED') == 'true', 'Write is limited to trusted scheduled GitLab main')
    api = GitHub(token)
    with tempfile.TemporaryDirectory(prefix='labs-release-') as folder:
        result = plan(api, args.repo, args.baseline, Path(folder), prefetch=args.prefetch)
        if result is None:
            print('No pending product commits')
        elif args.publish:
            print(publish(api, result))
        else:
            tag, _, _, body, assets, _ = result
            print(tag)
            print(body)
            for name, content in assets.items():
                print(name, len(content), sha(content))
            print('Dry run: no GitHub release written')


if __name__ == '__main__':
    try:
        main()
    except Hold as e:
        print(str(e)+'; scheduled retry, no release written')
    except (RuntimeError, ValueError, KeyError, OSError, subprocess.SubprocessError) as e:
        sys.exit('Labs release halted: '+str(e))
