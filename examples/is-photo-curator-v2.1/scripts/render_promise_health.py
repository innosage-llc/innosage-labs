#!/usr/bin/env python3
"""Render a self-contained local HTML dashboard and Markdown report from promise-health.json.

Adapted from InnoSage Draft's product-promise-health pattern:
- Joins promises/registry.json + promises/journeys.json at render time (never duplicates
  stale promise prose into promise-health.json or history JSON).
- Supports an optional bounded 30-run local history file (--history) storing only
  UTC timestamps, summary counts, and {promise_id: status} maps.
- Escapes all HTML values strictly against XSS, makes zero external network requests,
  and enforces privacy redaction (zero local paths, home directories, or tokens).
"""
import argparse
import datetime as dt
import html
import json
import re
from pathlib import Path

EXAMPLE_DIR = Path(__file__).resolve().parent.parent
DEFAULT_REGISTRY = EXAMPLE_DIR / 'promises' / 'registry.json'
DEFAULT_JOURNEYS = EXAMPLE_DIR / 'promises' / 'journeys.json'
MAX_HISTORY_RUNS = 30

PRIVATE_LEAK_RE = re.compile(
    r'(/Users/|/home/|[A-Za-z]:\\Users\\|/private/tmp|/var/folders/|/tmp/|127\.0\.0\.1:\d+|"token"\s*:\s*"[0-9a-f]{16}")',
    re.I,
)

STATUS_STYLE = {
    'passed': ('#14532d', '#dcfce7', 'PASSED'),
    'flaky': ('#854d0e', '#fef9c3', 'FLAKY'),
    'failed': ('#991b1b', '#fee2e2', 'FAILED'),
    'skipped': ('#334155', '#e2e8f0', 'SKIPPED'),
    'missing': ('#7c2d12', '#ffedd5', 'MISSING'),
    'blocked': ('#7f1d1d', '#fecaca', 'BLOCKED'),
}


def _assert_privacy_clean(label: str, text: str):
    match = PRIVATE_LEAK_RE.search(text)
    if match:
        raise RuntimeError(f'Privacy redaction failed on {label}: {match.group(0)}')


def update_history(history_path: Path, health: dict, *, max_runs: int = MAX_HISTORY_RUNS) -> dict:
    """Append a compact, prose-free run entry to history JSON and trim to the last max_runs."""
    if history_path.is_file():
        data = json.loads(history_path.read_text(encoding='utf-8'))
        runs = data.get('runs', []) if isinstance(data, dict) else []
    else:
        runs = []

    outcomes = {
        row['id']: row.get('status', 'missing')
        for row in health.get('promises', [])
        if isinstance(row, dict) and row.get('id')
    }
    entry = {
        'recorded_at': dt.datetime.now(dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
        'all_implemented_passed': bool(health.get('all_implemented_passed')),
        'summary': dict(health.get('summary') or {}),
        'outcomes': outcomes,
    }
    runs.append(entry)
    trimmed = runs[-max_runs:]
    payload = {
        'schema_version': 1,
        'product': health.get('product', 'is-photo-curator-v2.1'),
        'max_runs': max_runs,
        'runs': trimmed,
    }
    text = json.dumps(payload, ensure_ascii=False, indent=2) + '\n'
    _assert_privacy_clean('history JSON', text)
    history_path.parent.mkdir(parents=True, exist_ok=True)
    history_path.write_text(text, encoding='utf-8')
    return payload


def _join_rows(registry: dict, health: dict) -> list[dict]:
    health_by_id = {
        row['id']: row for row in health.get('promises', [])
        if isinstance(row, dict) and row.get('id')
    }
    joined = []
    for reg in registry.get('promises', []):
        pid = reg['id']
        run_row = health_by_id.get(pid, {})
        joined.append({
            'id': pid,
            'tier': reg.get('tier', ''),
            'category': reg.get('category', ''),
            'promise': reg.get('promise', ''),
            'promise_zh': reg.get('promise_zh', ''),
            'registry_status': reg.get('status', 'unknown'),
            'status': run_row.get('status', 'missing'),
            'positive_check': reg.get('positive_check') or '—',
            'detail': run_row.get('detail', ''),
            'last_known_risk': reg.get('last_known_risk', ''),
        })
    return joined


def render_markdown(registry: dict, journeys: dict, health: dict, history: dict | None = None) -> str:
    rows = _join_rows(registry, health)
    summary = health.get('summary') or {}
    product = registry.get('product', 'is-photo-curator-v2.1')
    rubric = registry.get('rubric_version', 'curation-v3')
    overall = 'PASS' if health.get('all_implemented_passed') else 'FAIL'

    lines = [
        f'# {product} · Product Promise Health ({overall})',
        '',
        f'- **Rubric:** `{rubric}` · **Storage:** `{registry.get("storage_slot", ".photo-curator/v2.1/")}`',
        f'- **Summary:** passed `{summary.get("passed", 0)}` · flaky `{summary.get("flaky", 0)}` · '
        f'failed `{summary.get("failed", 0)}` · skipped `{summary.get("skipped", 0)}` · '
        f'missing `{summary.get("missing", 0)}` · blocked `{summary.get("blocked", 0)}`',
        '',
        '## 4-Stage Guidance Journey',
        '',
        '| Stage | Actor | Promises |',
        '| --- | --- | --- |',
    ]
    for node in journeys.get('nodes', []):
        pids = ', '.join(f'`{p}`' for p in node.get('promises', []))
        lines.append(f'| **{node.get("label", "")}** ({node.get("label_zh", "")}) | `{node.get("actor", "")}` | {pids} |')

    lines.extend([
        '',
        '## Executable Product Promises',
        '',
        '| ID | Tier | Status | Promise | Last Known Risk |',
        '| --- | --- | --- | --- | --- |',
    ])
    for r in rows:
        badge = r['status'].upper()
        promise_txt = r['promise'].replace('|', '\\|')
        risk_txt = r['last_known_risk'].replace('|', '\\|')
        lines.append(f'| `{r["id"]}` | `{r["tier"]}` | **{badge}** | {promise_txt} | {risk_txt} |')

    if history and history.get('runs'):
        lines.extend([
            '',
            f'## Recent Runs (bounded last {history.get("max_runs", MAX_HISTORY_RUNS)})',
            '',
            f'- Recorded runs: `{len(history["runs"])}` (latest: `{history["runs"][-1]["recorded_at"]}`)',
        ])

    out = '\n'.join(lines) + '\n'
    _assert_privacy_clean('Markdown report', out)
    return out


def render_html(registry: dict, journeys: dict, health: dict, history: dict | None = None) -> str:
    esc = lambda s: html.escape(str(s), quote=True)
    rows = _join_rows(registry, health)
    summary = health.get('summary') or {}
    product = registry.get('product', 'is-photo-curator-v2.1')
    rubric = registry.get('rubric_version', 'curation-v3')
    overall_ok = bool(health.get('all_implemented_passed'))

    counters_html = []
    for key in ('passed', 'flaky', 'failed', 'skipped', 'missing', 'blocked'):
        fg, bg, label = STATUS_STYLE[key]
        val = int(summary.get(key, 0) or 0)
        counters_html.append(
            f'<div class="kpi" style="border-color:{fg}33;background:{bg}">'
            f'<span class="kpi-num" style="color:{fg}">{val}</span>'
            f'<span class="kpi-label" style="color:{fg}">{label}</span></div>'
        )

    stage_cards = []
    for node in journeys.get('nodes', []):
        pills = ''.join(f'<span class="pill">{esc(pid)}</span>' for pid in node.get('promises', []))
        stage_cards.append(
            '<div class="stage">'
            f'<div class="stage-title">{esc(node.get("label", ""))}</div>'
            f'<div class="stage-zh">{esc(node.get("label_zh", ""))}</div>'
            f'<p class="stage-desc">{esc(node.get("summary", ""))}</p>'
            f'<div class="stage-pills">{pills}</div>'
            '</div>'
        )

    table_rows = []
    for r in rows:
        fg, bg, label = STATUS_STYLE.get(r['status'], ('#334155', '#e2e8f0', r['status'].upper()))
        table_rows.append(
            '<tr>'
            f'<td><code>{esc(r["id"])}</code></td>'
            f'<td><span class="tier">{esc(r["tier"])}</span></td>'
            f'<td><span class="badge" style="color:{fg};background:{bg}">{esc(label)}</span>'
            f'<div class="sub">{esc(r["detail"])}</div></td>'
            f'<td><div class="p-en">{esc(r["promise"])}</div>'
            f'<div class="p-zh">{esc(r["promise_zh"])}</div>'
            f'<div class="sub"><code>{esc(r["positive_check"])}</code></div></td>'
            f'<td class="risk">{esc(r["last_known_risk"])}</td>'
            '</tr>'
        )

    history_block = ''
    if history and history.get('runs'):
        dots = []
        for run in history['runs']:
            ok = run.get('all_implemented_passed')
            color = '#16a34a' if ok else '#dc2626'
            title = f"{run.get('recorded_at', '')} · passed={run.get('summary', {}).get('passed', 0)} failed={run.get('summary', {}).get('failed', 0)}"
            dots.append(f'<span class="dot" style="background:{color}" title="{esc(title)}"></span>')
        history_block = (
            '<section class="card"><h2>Recent History '
            f'(last {len(history["runs"])} / {int(history.get("max_runs", MAX_HISTORY_RUNS))})</h2>'
            f'<div class="history-bar">{"".join(dots)}</div></section>'
        )

    overall_fg, overall_bg = ('#14532d', '#dcfce7') if overall_ok else ('#991b1b', '#fee2e2')
    overall_label = 'ALL ACTIVE CHECKS PASSED' if overall_ok else 'FAILURES DETECTED'

    doc = f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{esc(product)} · Product Promise Health</title>
<style>
  body{{margin:0;background:#f6f9f7;color:#17251d;font:14px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}}
  .wrap{{max-width:1180px;margin:0 auto;padding:24px 20px 48px}}
  header{{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;margin-bottom:20px}}
  h1{{margin:0;font-size:22px;color:#123322}}
  h2{{margin:0 0 12px;font-size:16px;color:#1b4332}}
  .meta{{color:#4b6355;font-size:13px}}
  .overall{{padding:6px 14px;border-radius:999px;font-weight:700;font-size:12px;letter-spacing:.03em;color:{overall_fg};background:{overall_bg}}}
  .kpis{{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:10px;margin-bottom:18px}}
  .kpi{{border:1px solid #d9e6de;border-radius:12px;padding:12px 14px;display:flex;flex-direction:column;gap:2px}}
  .kpi-num{{font-size:24px;font-weight:700;font-variant-numeric:tabular-nums}}
  .kpi-label{{font-size:11px;font-weight:700;letter-spacing:.05em}}
  .card{{background:#fff;border:1px solid #dce8df;border-radius:14px;padding:18px;margin-bottom:18px}}
  .stages{{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:12px}}
  .stage{{background:#f5faf7;border:1px solid #d9e9df;border-radius:12px;padding:12px}}
  .stage-title{{font-weight:700;color:#153b28}}
  .stage-zh{{font-size:12px;color:#3d6550;margin-bottom:6px}}
  .stage-desc{{margin:0 0 8px;font-size:12px;color:#354f41}}
  .stage-pills{{display:flex;flex-wrap:wrap;gap:4px}}
  .pill{{font-size:11px;background:#e4f0e8;color:#1d4e34;padding:2px 7px;border-radius:999px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}}
  table{{width:100%;border-collapse:collapse;font-size:13px}}
  th,td{{text-align:left;vertical-align:top;padding:10px 8px;border-top:1px solid #e6efe9}}
  th{{border-top:0;color:#3d6550;font-size:12px;text-transform:uppercase;letter-spacing:.03em}}
  code{{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;color:#184e34}}
  .tier{{display:inline-block;padding:2px 8px;border-radius:8px;background:#eef4f0;color:#2b4c3b;font-size:12px;white-space:nowrap}}
  .badge{{display:inline-block;padding:2px 9px;border-radius:999px;font-weight:700;font-size:11px;letter-spacing:.04em}}
  .p-en{{color:#17251d;font-weight:500}}
  .p-zh{{color:#496153;font-size:12px;margin-top:2px}}
  .sub{{color:#5a7063;font-size:11px;margin-top:4px;word-break:break-word}}
  .risk{{color:#5a4d3a;font-size:12px}}
  .history-bar{{display:flex;flex-wrap:wrap;gap:6px;align-items:center}}
  .dot{{width:12px;height:12px;border-radius:4px;display:inline-block}}
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <h1>{esc(product)} · Product Promise Health</h1>
      <div class="meta">Rubric <code>{esc(rubric)}</code> · Storage <code>{esc(registry.get('storage_slot', '.photo-curator/v2.1/'))}</code> · Single-file offline dashboard (0 external requests)</div>
    </div>
    <span class="overall">{esc(overall_label)}</span>
  </header>
  <section class="kpis">{"".join(counters_html)}</section>
  <section class="card">
    <h2>4-Stage Agent Guidance Flow</h2>
    <div class="stages">{"".join(stage_cards)}</div>
  </section>
  {history_block}
  <section class="card">
    <h2>Executable Product Promises ({len(rows)})</h2>
    <table>
      <thead><tr><th>ID</th><th>Tier</th><th>Status</th><th>Promise &amp; Check</th><th>Last Known Risk</th></tr></thead>
      <tbody>{"".join(table_rows)}</tbody>
    </table>
  </section>
</div>
</body>
</html>
"""
    _assert_privacy_clean('HTML dashboard', doc)
    return doc


def main(argv=None):
    parser = argparse.ArgumentParser(description='Render local HTML & Markdown promise health reports.')
    parser.add_argument('--health', required=True, type=Path, help='Input promise-health.json from run_promise_health.py')
    parser.add_argument('--registry', default=DEFAULT_REGISTRY, type=Path, help='Path to promises/registry.json')
    parser.add_argument('--journeys', default=DEFAULT_JOURNEYS, type=Path, help='Path to promises/journeys.json')
    parser.add_argument('--history', default=None, type=Path, help='Optional bounded 30-run local history JSON path')
    parser.add_argument('--out-html', default=None, type=Path, help='Output path for self-contained HTML dashboard')
    parser.add_argument('--out-md', default=None, type=Path, help='Output path for Markdown summary report')
    args = parser.parse_args(argv)

    registry = json.loads(args.registry.read_text(encoding='utf-8'))
    journeys = json.loads(args.journeys.read_text(encoding='utf-8'))
    health = json.loads(args.health.read_text(encoding='utf-8'))

    history = update_history(args.history, health) if args.history else None
    if args.out_html:
        html_doc = render_html(registry, journeys, health, history)
        args.out_html.parent.mkdir(parents=True, exist_ok=True)
        args.out_html.write_text(html_doc, encoding='utf-8')
    if args.out_md:
        md_doc = render_markdown(registry, journeys, health, history)
        args.out_md.parent.mkdir(parents=True, exist_ok=True)
        args.out_md.write_text(md_doc, encoding='utf-8')
    if not args.out_html and not args.out_md:
        print(render_markdown(registry, journeys, health, history), end='')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
