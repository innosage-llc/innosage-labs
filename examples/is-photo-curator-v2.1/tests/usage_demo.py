"""Run a one-photo Menu 1 review in a disposable install. Offline by default."""
import argparse
import contextlib
import io
import http.client
import os
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request
import webbrowser
from unittest import mock

SKILL = Path(__file__).resolve().parents[1] / 'skill' / 'is-photo-curator'
PHOTO = dict(decisions=[dict(numbers=[1], keep=True, reason='Clear smile against the park trees.')])
EVENT = dict(events=[dict(title='Sunny park', summary='A portrait on the lawn', idea='A walk in the park',
                         scenes=[dict(title='Portrait', numbers=[1], advice='Keep the open smile.')])])
PRIVATE = 'fixture-private@example.invalid'


@contextlib.contextmanager
def without_codex():
    """Keep system media tools, but isolate the fixture from Codex and user profiles."""
    paths = [p for p in os.get_exec_path() if p and not shutil.which('codex', path=p)]
    clean = {k: v for k, v in os.environ.items() if not k.startswith(('CODEX_', 'OPENAI_'))}
    with tempfile.TemporaryDirectory() as home, mock.patch.dict(os.environ, clean, clear=True):
        os.environ.update(PATH=os.pathsep.join(paths), HOME=home, USERPROFILE=home)
        assert not shutil.which('codex')
        yield


def stream(auth, reply, *, after=None, missing=False, reroute=False, sequence=1):
    """Codex app-server stdio fixture. Duplicated totals, unrelated turn and nested detail."""
    server = mock.MagicMock()
    server.__enter__.return_value = server
    server.stdin = io.BytesIO()
    account = lambda method: dict(account=dict(type=method, email=PRIVATE), requiresOpenaiAuth=True)
    thread, turn = f'fixture-thread-{sequence}', 'fixture-turn'
    ids = dict(threadId=thread, turnId=turn)
    usage = dict(inputTokens=5000, cachedInputTokens=4000, outputTokens=250,
                 reasoningOutputTokens=100, totalTokens=5250)
    data = [
        dict(id=1, result={}), dict(id=3, result=dict(config={})),
        dict(id=4, result=account(auth)),
        dict(id=5, result=dict(thread=dict(id=thread), modelProvider='openai', model='gpt-6-luna')),
        dict(id=6, result=account(auth)),
        dict(id=7, result=dict(turn=dict(id=turn, status='inProgress'))),
        dict(method='thread/tokenUsage/updated', params=dict(threadId='unrelated', turnId=turn,
                                                             tokenUsage=dict(total=usage))),
        dict(method='thread/tokenUsage/updated', params=dict(threadId=thread, turnId='prior',
                                                             tokenUsage=dict(total=usage))),
    ]
    if not missing:
        event = dict(method='thread/tokenUsage/updated', params=dict(**ids, tokenUsage=dict(total=usage, last=usage)))
        data.extend([event, event])
    if reroute:
        data.append(dict(method='model/rerouted', params=dict(**ids, toModel=PRIVATE)))
    data.extend([
        dict(method='item/completed', params=dict(**ids, item=dict(type='agentMessage', text=json.dumps(reply)))),
        dict(method='turn/completed', params=dict(threadId=thread, turn=dict(id=turn, status='completed'))),
        dict(id=8, result=account(after or auth)),
    ])
    server.stdout = io.BytesIO(b''.join(json.dumps(row).encode() + b'\n' for row in data))
    return server


@contextlib.contextmanager
def album():
    """Return an installed launcher, deployed runtime and isolated loopback workbench."""
    with tempfile.TemporaryDirectory(prefix='usage-demo-') as tmp:
        directory = Path(tmp).resolve()
        install = directory / 'skill' / SKILL.name
        shutil.copytree(SKILL, install, ignore=shutil.ignore_patterns('__pycache__'))
        scripts = install / 'scripts'
        root = directory / 'Sunny Park'
        root.mkdir()
        sys.path.insert(0, str(scripts))
        saved = {name: sys.modules.pop(name) for name in ('workspace', 'hero_sample') if name in sys.modules}
        try:
            import hero_sample
            import workspace
            hero_sample._write_jpeg(root / 'portrait.jpg', hero_sample._draw_park_portrait(),
                                    captured='2026:10:05 09:20:00')
            runtime = workspace.runtime_for(root)
            workspace.deploy(runtime)
            def launch(*args):
                job = subprocess.run([sys.executable, '-B', str(scripts / 'workspace.py'), '--root', str(root),
                                      *args, *([] if args[0] == 'curation-status' else ['--no-open'])],
                                     capture_output=True, timeout=220)
                if job.returncode:
                    raise RuntimeError('Review did not complete. Check the current batch.')
                return json.loads(job.stdout)
            with subprocess.Popen([sys.executable, '-B', 'app_v2.py', '--no-open'], cwd=runtime,
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as server:
                try:
                    for _ in range(100):
                        url = workspace.service_url(runtime)
                        if url:
                            break
                        time.sleep(.1)
                    if not url:
                        raise RuntimeError('Demo server did not start.')
                    yield launch, runtime, url
                finally:
                    server.terminate()
        finally:
            sys.path.remove(str(scripts))
            for name in ('workspace', 'hero_sample'):
                sys.modules.pop(name, None)
            sys.modules.update(saved)


def usage(url):
    def read(path):
        with urllib.request.urlopen(url + path, timeout=10) as response:
            raw = response.read()
            from usage_loopback import _DUMMY
            assert PRIVATE.encode() not in raw and _DUMMY.encode() not in raw and b'usage_record' not in raw
            return json.loads(raw)['review_summary']['usage']
    result = read('workbench')
    assert result == read('review-help')
    assert PRIVATE not in json.dumps(result)
    return result


@contextlib.contextmanager
def deployed_review(runtime):
    """Isolate reviewer modules alongside the shared Hero fixture's runtime imports."""
    import hero_sample
    import importlib
    names = ('review_usage', 'codex_review_usage', 'review_sheets')
    saved = {name: sys.modules.pop(name) for name in names if name in sys.modules}
    try:
        mods, restore = hero_sample.load_deployed_runtime(runtime)
        try:
            mods['codex_review_usage'] = importlib.import_module('codex_review_usage')
            yield mods
        finally:
            restore()
    finally:
        for name in names:
            sys.modules.pop(name, None)
        sys.modules.update(saved)


@contextlib.contextmanager
def direct_fixture(client, payload, model='gpt-6-luna'):
    """Run the production Responses client against one offline response, with no Codex fallback."""
    import usage_loopback
    sample = dict(input_tokens=5000, input_tokens_details=dict(cached_tokens=4000),
                  output_tokens=250, output_tokens_details=dict(reasoning_tokens=100), total_tokens=5250)
    with usage_loopback.provider([payload], [sample], direct=True, model=model, tier='default') as fixture:
        def loopback(host, timeout):
            assert host == 'api.openai.com'
            return http.client.HTTPConnection(*fixture.server_address, timeout=timeout)
        with mock.patch.object(client, 'HTTPSConnection', loopback), \
                mock.patch.object(client, 'start_server', side_effect=AssertionError), \
                mock.patch.dict(os.environ, OPENAI_API_KEY=usage_loopback._DUMMY):
            yield fixture


def offline(launch, runtime, method, provider=None, *, retry=False, switch=False):
    import usage_loopback
    first = launch('curate', '--menu', '1', '--begin-first')
    progress = runtime / 'curation-progress.json'
    with deployed_review(runtime) as mods:
        client = mods['codex_review_usage']
        # Only the test harness can mark synthetic runs. No simulation inputs on the web server.
        state = mods['curation'].load()
        state['usage_record']['simulated'] = True
        mods['journal'].save(progress, state)
        seq = 0
        def submit(task, payload=None, *, repeat=False):
            nonlocal seq
            seq += 1
            api = (method == 'api_key') != (switch and payload == EVENT)
            direct = api and not provider
            with contextlib.ExitStack() as stack:
                if not direct:
                    stack.enter_context(mock.patch.dict(os.environ, OPENAI_API_KEY=usage_loopback._DUMMY))
                if direct:
                    fixture = stack.enter_context(direct_fixture(client, payload))
                elif provider:
                    supported = client.supported_config
                    def isolated(config):
                        if config.get('openai_base_url') != provider.endpoint or supported(config):
                            return False
                        return supported(dict(config, openai_base_url=None))
                    stack.enter_context(mock.patch.object(client, 'Popen', provider.popen))
                    stack.enter_context(mock.patch.object(client, 'supported_config', isolated))
                else:
                    fake = stream('apiKey' if api else 'chatgpt', payload, sequence=seq)
                    stack.enter_context(mock.patch.object(client, 'start_server', return_value=fake))
                output = stack.enter_context(contextlib.redirect_stdout(io.StringIO()))
                mods['curation'].run('curation-submit', expected=first['run'], batch=task['task']['number'],
                                     no_open=True, begin_next=True, codex=not direct, openai_api=direct,
                                     allow_api_cost=api)
                result = json.loads(output.getvalue().strip().splitlines()[-1])
                if direct:
                    assert fixture.calls == int(bool(payload) and not repeat)
                elif not provider:
                    requests = fake.stdin.getvalue()
                    assert requests.count(b'"method": "turn/start"') == int(bool(payload) and not repeat)
                    assert PRIVATE.encode() not in requests and str(runtime).encode() not in requests
                return result
        if retry:
            try:
                submit(first, dict(decisions=[]))
            except ValueError:
                state = mods['curation'].load()
                assert state['claim']['requirement'] == 'photos'
                assert state['usage_record']['attempts'][0]['counts'] == [5000, 4000, 250, 100]
            else:
                raise AssertionError('Missing decision bypassed the batch guard')
        finish = submit(first, PHOTO)
        assert submit(first, repeat=True)['repeated']
        events = submit(finish)
        done = submit(events, EVENT)
        assert done['completed'] and done['verification']['run'] == first['run']
        assert PRIVATE not in progress.read_text()
        for item in runtime.rglob('*'):
            if item.is_file() and usage_loopback._DUMMY.encode() in item.read_bytes():
                raise AssertionError('Fixture credential leaked into the workspace')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('method', choices=('chatgpt', 'api_key'))
    parser.add_argument('--loopback', action='store_true',
                        help='API only, macOS. Run installed Codex against a sandboxed local mock.')
    parser.add_argument('--browser', action='store_true', help='Check rendered totals and reload in Playwright')
    parser.add_argument('--no-open', action='store_true')
    parser.add_argument('--check', action='store_true', help='Verify and exit without opening a browser')
    args = parser.parse_args()
    with album() as (launch, runtime, url):
        if args.loopback:
            if args.method != 'api_key':
                parser.error('--loopback requires api_key')
            import usage_loopback
            with usage_loopback.provider([PHOTO, EVENT]) as fake:
                offline(launch, runtime, args.method, provider=fake)
                assert fake.calls == 2
            result = usage(url)
            assert result['raw'] == 4864 and result['cached'] == 2048 and result['reasoning'] == 256
            assert result['usd'] is None and result['model'] is None
        else:
            with without_codex() if args.method == 'api_key' else contextlib.nullcontext():
                offline(launch, runtime, args.method)
                result = usage(url)
            assert result['raw'] == 10500
            assert result['usd'] == (0.00053 if args.method == 'api_key' else None)
        assert result['method'] == args.method and result['simulated'] and result['status'] == 'simulated'
        if args.browser:
            test = Path(__file__).with_name('usage_browser.cjs')
            check = subprocess.run(['node', str(test)], input=json.dumps(dict(url=url, usage=result)),
                                   text=True, capture_output=True, timeout=70)
            if check.returncode:
                raise RuntimeError('Rendered token usage failed browser checks.')
        print(json.dumps(result), flush=True)
        if not args.check:
            if not args.no_open:
                webbrowser.open(url)
            print('Simulation ready. Open this private link locally and expand 本轮核验摘要.', flush=True)
            print(url, flush=True)
            input('Press Enter to stop and remove the temporary sample.\n')


if __name__ == '__main__':
    main()
