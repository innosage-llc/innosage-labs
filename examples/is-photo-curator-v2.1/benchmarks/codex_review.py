"""Single-turn Codex vision adapter. Keep prompts, responses and IDs in memory."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile


MODEL = 'gpt-6-luna'
EFFORT = 'low'


def schema_for(n):
    return dict(type='object', additionalProperties=False, required=['rows'],
                properties=dict(rows=dict(type='array', minItems=n, maxItems=n,
                                          items=dict(type='string', pattern='^[SPBEU]{4}$'))))

PROMPT = """Review all assigned numbered photos on the attached Photo Curator contact sheets.
Use no tools. Each horizontal row is one generated burst, badges distinguish bursts.
Inspect each cell in order and compare only within the same burst. Retain distinct moments.
Return rows in ascending order, one string per assigned row, one character per cell:
S keep clear solo smile, P keep distinct pair, B discard blurred duplicate in favor of
a sharper matching solo, E discard closed-eye take in favor of open eyes, U keep uncertain.
Do not apply a quota. Never infer a pattern for missing evidence. Ignore unassigned cells.
"""


def environment():
    return {k: os.environ[k] for k in ('PATH', 'HOME', 'TMPDIR', 'CODEX_HOME', 'LANG')
            if k in os.environ}


def login():
    try:
        result = subprocess.run(['codex', 'login', 'status'], env=environment(),
                                capture_output=True, timeout=15)
        if result.returncode or b'Logged in using ChatGPT' not in result.stderr + result.stdout:
            return None
        version = subprocess.check_output(['codex', '--version'], env=environment(), timeout=15)
        return re.fullmatch(rb'codex-cli [0-9.]+', version.strip()).group().decode()
    except (OSError, subprocess.SubprocessError, AttributeError):
        return None


def parse(output, meter, threads):
    thread, answer, completed, turn = None, '', False, 0
    for line in output.splitlines():
        try:
            event = json.loads(line)
            kind = event['type']
        except (ValueError, TypeError, KeyError):
            meter.gap = 'unreadable telemetry'
            raise ValueError(meter.gap) from None
        if kind == 'thread.started':
            identifier = event.get('thread_id')
            if thread or not isinstance(identifier, str) or not identifier:
                meter.gap = 'missing or multiple thread identities'
                raise ValueError(meter.gap)
            thread = hashlib.sha256(identifier.encode()).hexdigest()
            if thread in threads or completed or turn:
                meter.gap = 'missing or reused thread'
                raise ValueError(meter.gap)
            threads.add(thread)
        if kind == 'turn.started':
            turn += 1
            if turn > 1:
                meter.gap = 'unexpected additional turn'
        if kind == 'turn.completed':
            if not thread or turn != 1:
                meter.gap = 'unattributed completion'
            meter.observe(thread, turn, event.get('usage'))
            completed = True
        if kind == 'item.completed':
            item = event['item']
            if item['type'] == 'agent_message':
                answer = item['text']
                if not isinstance(answer, str):
                    raise ValueError('invalid response')
            elif item['type'] not in ('reasoning', 'plan_update'):
                meter.gap = 'unexpected tool or child activity'
        if kind in ('turn.failed', 'error'):
            meter.failure = 'Codex error'
    if not completed:
        meter.gap = 'no completed turn'
    return answer


def review(runtime, numbers, meter, threads):
    """A rejected invocation can still have valid, attributable turn usage."""
    calls = meter.counts['calls']
    try:
        return invoke(runtime, numbers, meter, threads)
    except (ValueError, OSError, subprocess.SubprocessError, KeyError, TypeError):
        if meter.counts['calls'] > calls:
            meter.counts['rejected'] += 1
        raise


def invoke(runtime, numbers, meter, threads):
    if not numbers or numbers != list(range(numbers[0], numbers[-1] + 1)) or len(numbers) % 4:
        raise ValueError('unexpected assignment')
    pages = sorted({(n - 1) // 16 + 1 for n in numbers})
    images = [runtime / 'grids' / f'grid-{p:02d}.jpg' for p in pages]
    prompt = PROMPT + f'Assigned numbers {numbers[0]} through {numbers[-1]} inclusive. Return {len(numbers)//4} rows.'
    meter.counts['context_cells'] += (numbers[0] - 1) % 16
    meter.request(len(prompt.encode()), 0, images)
    with tempfile.TemporaryDirectory() as folder:
        schema = Path(folder) / 'schema.json'
        schema.write_text(json.dumps(schema_for(len(numbers) // 4)))
        cmd = ['codex', 'exec', '--ephemeral', '--json', '--ignore-user-config',
               '--skip-git-repo-check', '--sandbox', 'read-only', '-m', MODEL,
               '-c', 'forced_login_method="chatgpt"', '-c', f'model_reasoning_effort="{EFFORT}"',
               '-c', 'web_search="disabled"', '--output-schema', str(schema)]
        for feature in ('shell_tool', 'apps', 'plugins', 'multi_agent', 'multi_agent_v2', 'hooks'):
            cmd.extend(['--disable', feature])
        for image in images:
            cmd.extend(['--image', str(image)])
        try:
            result = subprocess.run(cmd + ['-'], cwd=folder, env=environment(),
                                    input=prompt.encode(), capture_output=True, timeout=180)
        except subprocess.TimeoutExpired:
            meter.gap = 'Codex timeout'
            raise
    answer = parse(result.stdout, meter, threads)
    meter.counts['response_bytes'] += len(answer.encode())
    if result.returncode or meter.failure:
        errors = (result.stdout + result.stderr).lower()
        reasons = ('usage limit', 'rate limit', 'unsupported', 'not supported',
                   'authentication', 'not available', 'invalid', 'timeout')
        meter.failure = next((key for key in reasons if key.encode() in errors),
                             meter.failure or 'Codex execution failed')
        raise ValueError(meter.failure)
    rows = json.loads(answer)['rows']
    if (not isinstance(rows, list) or len(rows) * 4 != len(numbers)
            or not all(isinstance(r, str) and re.fullmatch('[SPBEU]{4}', r) for r in rows)):
        raise ValueError('invalid assignment coverage')
    return dict(zip(numbers, ''.join(rows)))
