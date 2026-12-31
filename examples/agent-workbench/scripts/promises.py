"""Run the Labs promise-health runner with strict coverage for this example."""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT.parent / 'is-photo-curator-v2.1/scripts'))
sys.path.insert(0, str(ROOT / 'tests'))
from run_promise_health import evaluate_promise_health

registry = ROOT / 'promises/registry.json'
cases = json.loads(registry.read_text())['promises']
expected = {f'AW-{i:02}': 'contracts.Workbench.test_' + name
            for i, name in enumerate(('launch', 'terminal', 'browser', 'context', 'selection',
                                      'install', 'shared', 'dedicated', 'guide'), 1)}
if len(cases) != len(expected) or {p['id']: p['positive_check'] for p in cases} != expected:
    sys.exit('Missing, duplicate or remapped promise check')
for case in cases:
    fixture = 'fixtures/install.json' if case['id'] == 'AW-09' else 'fixtures/thread.json'
    if case['fixture'] != fixture or not (ROOT / fixture).is_file():
        sys.exit(f"{case['id']} missing fixture")
report, code = evaluate_promise_health(registry)
print(json.dumps(report, indent=2))
sys.exit(code or int(report['summary']['passed'] != len(expected)))
