"""Synthetic Responses for a local macOS Codex app-server. Never use real inputs."""
import json
import re
import shutil
import tempfile
import threading
import uuid
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from socketserver import TCPServer
from subprocess import DEVNULL, PIPE, Popen


USAGE = dict(input_tokens=2048, input_tokens_details=dict(cached_tokens=1024),
             output_tokens=384, output_tokens_details=dict(reasoning_tokens=128),
             total_tokens=2432)
_DUMMY = 'fixture-only-no-credential'

# Fail closed without Seatbelt. Only allow the CLI, system libraries, local
# preferences needed for managed settings, a disposable home and one TCP port.
_POLICY = """
(version 1)
(deny default)
(allow process-exec (literal (param "CLI")))
(allow file-read-metadata sysctl-read ipc-posix-shm-read-data)
(allow file-read* (subpath "/System/Library") (subpath "/usr/lib")
    (literal "/dev/urandom") (literal "/dev/random") (literal "/private/etc/localtime")
    (literal (param "CLI")) (literal "/"))
(allow file-read* file-write* (subpath (param "TEMP")) (literal "/dev/null"))
(allow mach-lookup (global-name "com.apple.cfprefsd.daemon") (global-name "com.apple.cfprefsd.agent"))
(allow network-outbound (remote tcp "localhost:{port}"))
"""
_CONFIG = """
cli_auth_credentials_store = "file"
check_for_update_on_startup = false
web_search = "disabled"
project_doc_max_bytes = 0
[analytics]
enabled = false
[feedback]
enabled = false
[otel]
exporter = "none"
trace_exporter = "none"
[features]
hooks = false
plugins = false
apps = false
multi_agent = false
multi_agent_v2 = false
shell_tool = false
shell_snapshot = false
api_key_model_discovery = false
responses_websockets = false
responses_websockets_v2 = false
"""


def _stream(number, reply, usage, model, tier):
    text = json.dumps(reply)
    response = dict(id=f'resp_{number}', object='response', status='in_progress',
                    model=model, service_tier=tier, output=[])
    item = dict(id=f'msg_{number}', type='message', role='assistant', status='in_progress', content=[])
    yield dict(type='response.created', response=response)
    yield dict(type='response.output_item.added', output_index=0, item=item)
    yield dict(type='response.output_text.delta', output_index=0, content_index=0,
               item_id=item['id'], delta=text)
    item = dict(item, status='completed', content=[dict(type='output_text', text=text, annotations=[])])
    yield dict(type='response.output_item.done', output_index=0, item=item)
    yield dict(type='response.completed', response=dict(response, status='completed',
                                                        output=[item], usage=usage))


class _Responses(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    timeout = 5

    def log_message(self, *args):
        pass

    def do_GET(self):
        # The built-in provider tries a websocket first. HTTP/1.1 426 selects
        # the normal streaming POST without retry errors on CLI 0.177.4.
        if self.path != '/v1/responses' or self.headers.get('Upgrade', '').lower() != 'websocket':
            self.send_error(404)
            return
        self.send_response(426)
        self.send_header('Connection', 'close')
        self.send_header('Content-Length', '0')
        self.end_headers()

    def do_POST(self):
        mock = self.server
        if (self.path != '/v1/responses' or self.headers.get('Authorization') != 'Bearer ' + _DUMMY
                or mock.calls >= len(mock.fixtures)):
            self.send_error(400)
            return
        size = int(self.headers['Content-Length'])
        body = self.rfile.read(size) if 0 < size <= 64 * 1024 * 1024 else None
        if not body or len(body) != size:
            self.send_error(400)
            return
        reply, usage = mock.fixtures[mock.calls]
        mock.calls += 1
        events = _stream(uuid.uuid4().hex, reply, usage, mock.model, mock.tier)
        if mock.direct:
            request = json.loads(body)
            if (request['store'] is not False or request['model'] != 'gpt-6-luna'
                    or request['service_tier'] != 'default' or _DUMMY.encode() in body):
                self.send_error(400)
                return
            payload = json.dumps(list(events)[-1]['response']).encode()
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
            return
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.send_header('Connection', 'close')
        self.end_headers()
        for seq, event in enumerate(events):
            event['sequence_number'] = seq
            self.wfile.write(f"event: {event['type']}\ndata: {json.dumps(event)}\n\n".encode())


class _Provider(TCPServer):
    calls = 0

    def handle_error(self, request, client_address):
        self.failed = True  # Never dump request details or traceback.

    def popen(self, argv, **kwargs):
        """Replace only the test launch. Ignore caller environment and working directory."""
        if list(argv[:3]) != ['codex', 'app-server', '--stdio'] or len(argv[3:]) % 2:
            raise ValueError('Expected Codex app-server stdio')
        for flag, value in zip(argv[3::2], argv[4::2]):
            if flag == '--disable' and re.fullmatch('[a-z0-9_]+', value):
                continue
            if flag == '-c' and value in ('web_search="disabled"', 'project_doc_max_bytes=0',
                                          'analytics.enabled=false'):
                continue
            raise ValueError('Unexpected CLI option')
        installed = shutil.which('codex')
        if not installed:
            raise FileNotFoundError('Install the Codex CLI to run this fixture')
        cli = str(Path(installed).resolve(strict=True))
        home = Path(tempfile.mkdtemp(dir=self.root))
        codex = home / '.codex'
        codex.mkdir(mode=0o700)
        (codex / 'auth.json').write_text(json.dumps({'OPENAI_API_KEY': _DUMMY}))
        (codex / 'config.toml').write_text(f'openai_base_url = "{self.endpoint}"\n' + _CONFIG)
        env = dict(HOME=str(home), USERPROFILE=str(home), CODEX_HOME=str(codex), TMPDIR=str(home),
                   LANG='C', PATH='/usr/bin:/bin')
        command = ['/usr/bin/sandbox-exec', '-D', 'CLI=' + cli, '-D', 'TEMP=' + str(home),
                   '-p', _POLICY.format(port=self.server_address[1]), cli, *argv[1:]]
        streams = {key: kwargs[key] for key in ('text', 'encoding', 'bufsize')
                   if key in kwargs}
        child = Popen(command, env=env, cwd=home, stdin=PIPE, stdout=PIPE, stderr=DEVNULL, **streams)
        self.children.append(child)
        return child


@contextmanager
def provider(replies, usages=None, *, direct=False, model='fixture-unknown', tier='priority'):
    """One JSON object and optional Responses usage object per request, in order."""
    if usages is None:
        usages = [USAGE] * len(replies)
    if len(usages) != len(replies):
        raise ValueError('Provide one usage per reply')
    with tempfile.TemporaryDirectory() as root, _Provider(('127.0.0.1', 0), _Responses) as mock:
        mock.direct, mock.model, mock.tier = direct, model, tier
        mock.root = Path(root).resolve()
        mock.endpoint = f'http://127.0.0.1:{mock.server_address[1]}/v1'
        mock.fixtures = list(zip(replies, usages))
        mock.children = []
        mock.failed = False
        worker = threading.Thread(target=mock.serve_forever, args=(0.05,), daemon=True)
        worker.start()
        try:
            yield mock
        finally:
            for child in mock.children:
                if child.poll() is None:
                    child.kill()
                child.wait()
            mock.shutdown()
            worker.join()
        if mock.failed:
            raise AssertionError('Invalid synthetic Responses request')
