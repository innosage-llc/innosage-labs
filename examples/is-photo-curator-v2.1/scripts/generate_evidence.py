#!/usr/bin/env python3
"""Generate deterministic, privacy-redacted runtime evidence from the Hero Fixture.

Runs fixtures/hero_generator.py + fixtures/hero_transcript.json through the REAL
Photo Curator v2.1 Python runtime in a disposable temp folder (0 LLM tokens,
deterministic stub cues for VID_0010.mp4 / IMG_0005.jpg, zero private paths).
"""
import argparse
import hashlib
import importlib
import json
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from unittest.mock import patch

EXAMPLE_DIR = Path(__file__).resolve().parent.parent
FIXTURES_DIR = EXAMPLE_DIR / 'fixtures'
SCRIPTS_DIR = EXAMPLE_DIR / 'skill' / 'is-photo-curator' / 'scripts'
PROMISES_DIR = EXAMPLE_DIR / 'promises'
DEFAULT_OUT = EXAMPLE_DIR / 'docs' / 'evidence' / 'hero'

PRIVATE_LEAK_RE = re.compile(
    r'(/Users/|/home/|[A-Za-z]:\\Users\\|127\.0\.0\.1:\d+|/var/folders/|/tmp/|pc-hero-|"token":"[0-9a-f]{16}")',
    re.I,
)


def _sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _screenshot_artifacts(out_dir):
    # Replay regenerates the JSON and grid only. Preserve the actual capture
    # revision only when the existing screenshot is byte-for-byte unchanged.
    ledger = out_dir / 'ledger.json'
    previous = json.loads(ledger.read_text(encoding='utf-8')) if ledger.is_file() else {}
    prior = {row['file']: row for row in previous.get('artifacts', [])}
    for name in ('workbench-events.png', 'workbench-verify-summary.png'):
        path = out_dir / name
        if not path.is_file():
            continue
        row = dict(file=name, bytes=path.stat().st_size, sha256=_sha256_file(path))
        old = prior.get(name, {})
        if old.get('sha256') == row['sha256']:
            for key in ('captured_at_commit', 'runtime_sha256'):
                if key in old:
                    row[key] = old[key]
        yield row


def _redact_text(text: str, root: Path, runtime: Path) -> str:
    cleaned = str(text)
    for prefix, repl in ((str(runtime), '<FOLDER>/.photo-curator/v2.1'), (str(root), '<FOLDER>')):
        cleaned = cleaned.replace(prefix, repl)
    cleaned = re.sub(r'"token":"[0-9a-f]{16}"', '"token":"<REDACTED>"', cleaned)
    return cleaned


def _load_deployed(runtime: Path):
    saved_path = list(sys.path)
    saved_mods = {}
    mod_names = [
        'platform_io', 'journal', 'operations', 'portable_images', 'burst_gif',
        'scan', 'cleanup', 'highlights', 'event_desk', 'video_review',
        'audio_setup', 'qwen_local', 'video_speech', 'video_ambience',
        'video_context', 'video_analysis', 'video_segments', 'video_screen',
        'video_jobs', 'video_progress', 'video_previews', 'video_detail',
        'video_waveform', 'video_export', 'preview_media', 'live_preview',
        'live_covers', 'merge_review', 'workflow', 'feedback', 'feedback_evidence',
        'review_usage', 'codex_review_usage', 'review_sheets', 'review_help', 'curation', 'curation_control', 'curation_batch',
        'curation_diagnostics', 'video_grids', 'library_export', 'asset_manifest',
        'event_movie', 'movie_brief', 'movie_assist', 'movie_score', 'movie_styles',
        'app_v2',
    ]
    for name in mod_names:
        if name in sys.modules:
            saved_mods[name] = sys.modules.pop(name)
    sys.path.insert(0, str(runtime))
    loaded = {}
    try:
        for name in (
            'platform_io', 'journal', 'scan', 'workflow', 'merge_review',
            'live_covers', 'video_review', 'video_context', 'event_desk',
            'curation', 'curation_control', 'curation_batch', 'highlights',
        ):
            loaded[name] = importlib.import_module(name)
    except Exception:
        sys.path[:] = saved_path
        sys.modules.update(saved_mods)
        raise

    def restore():
        for name in mod_names:
            sys.modules.pop(name, None)
        sys.modules.update(saved_mods)
        sys.path[:] = saved_path

    return loaded, restore


def _build_stub_cues(stub_spec: dict, *, prefix: str):
    cues = []
    if prefix == 'L':
        idx = 1
        for row in stub_spec.get('speech', []):
            cues.append({
                'id': f'L{idx}', 'kind': 'speech',
                'at': row['at'], 'end': row['end'], 'text': row['text'],
            })
            idx += 1
        for row in stub_spec.get('ambient', []):
            cues.append({
                'id': f'L{idx}', 'kind': 'ambient',
                'at': row['at'], 'end': row['end'], 'text': row['text'],
                'score': row.get('score', 0.85),
            })
            idx += 1
        return cues
    for idx, row in enumerate(stub_spec.get('speech', []), 1):
        cues.append({
            'id': f'S{idx}', 'kind': 'speech',
            'at': row['at'], 'end': row['end'], 'text': row['text'],
        })
    for idx, row in enumerate(stub_spec.get('ambient', []), 1):
        cues.append({
            'id': f'A{idx}', 'kind': 'ambient',
            'at': row['at'], 'end': row['end'], 'text': row['text'],
            'score': row.get('score', 0.85),
        })
    return cues


def _seed_deterministic_audio(mods, runtime: Path, data: dict, video_view: dict, stub_specs: dict):
    """Write deterministic local cue caches matching v2.1's exact context schema (0 model downloads)."""
    vc = mods['video_context']
    vr = mods['video_review']
    journal = mods['journal']

    # 1. Seed video context caches for every video item.
    for item in video_view.get('items', []):
        name = Path(item['path']).name
        plan = item.get('segment_plan') or {}
        spec = stub_specs.get(name, {})
        speech_rows = spec.get('speech', [])
        ambient_rows = spec.get('ambient', [])
        cues = _build_stub_cues(spec, prefix='V')
        entry = {
            'version': vc.VERSION,
            'id': item['id'],
            'sha256': item['sha256'],
            'plan': plan.get('key', ''),
            'duration': item['analysis']['duration'],
            'audio': True,
            'mode': 'audio_visual',
            'speech': {
                'status': 'ok' if speech_rows else 'empty',
                'engine': 'deterministic-stub',
                'lines': speech_rows,
            },
            'ambient': {
                'status': 'ok' if ambient_rows else 'empty',
                'engine': 'deterministic-stub',
                'events': ambient_rows,
            },
            'cues': cues,
        }
        entry['key'] = vc._hash(entry)
        path = vc._index(item)
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        journal.save(path, entry)

    # 2. Seed Live Photo cue cache for IMG_0005.jpg.
    for pair in vc._pairs(data):
        photo, motion = pair
        name = Path(photo['path']).name
        spec = stub_specs.get(name)
        if not spec:
            continue
        cues = _build_stub_cues(spec, prefix='L')
        entry = {
            'version': 1,
            'pair': vc._pair_key(pair),
            'id': photo['id'],
            'audio': True,
            'speech': {'status': 'empty', 'engine': 'deterministic-stub', 'lines': []},
            'ambient': {'status': 'ok', 'engine': 'deterministic-stub', 'events': spec.get('ambient', [])},
            'cues': cues,
        }
        entry['key'] = vc._hash(entry)
        path = vc._sound_file(pair)
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        journal.save(path, entry)


def _write_temp_json(tmp_dir: Path, name: str, payload: dict) -> Path:
    path = tmp_dir / name
    path.write_text(json.dumps(payload, ensure_ascii=False), encoding='utf-8')
    return path


def _inspect_pending(mods, state, final=False):
    return mods['curation'].inspect(state, final=final)


def run_hero_replay(out_evidence_dir: Path | None = None):
    """Execute the full Hero Fixture golden + adversarial replay and optionally export evidence."""
    if str(FIXTURES_DIR) not in sys.path:
        sys.path.insert(0, str(FIXTURES_DIR))
    import hero_generator

    transcript = json.loads((FIXTURES_DIR / 'hero_transcript.json').read_text(encoding='utf-8'))
    golden = transcript['golden']
    adversarial_defs = {row['id']: row for row in transcript['adversarial_gates']}

    with tempfile.TemporaryDirectory(prefix='pc-hero-run-') as td:
        base = Path(td).resolve()
        root = base / 'sunny-park-and-birthday'
        tmp_json = base / 'submissions'
        tmp_json.mkdir()

        hero_generator.build_hero_fixture(root)
        originals_before = {
            p.name: _sha256_file(p) for p in sorted(root.iterdir()) if p.is_file()
        }

        # Initialize single-root .photo-curator/v2.1/ via real workspace.py.
        if str(SCRIPTS_DIR) not in sys.path:
            sys.path.insert(0, str(SCRIPTS_DIR))
        import workspace as ws_pkg
        runtime = ws_pkg.runtime_for(root, create=True)
        ws_pkg.deploy(runtime)

        mods, restore = _load_deployed(runtime)
        try:
            journal = mods['journal']
            workflow = mods['workflow']
            merge_review = mods['merge_review']
            live_covers = mods['live_covers']
            vr = mods['video_review']
            vc = mods['video_context']
            ed = mods['event_desk']
            cur = mods['curation']
            control = mods['curation_control']
            batch = mods['curation_batch']

            # Enable folder audio preference so Live Photo + video speech cues are authorized.
            control.set_audio(runtime, True)

            # Stage 1: Real local scan + contact sheets + video preparation.
            workflow.scan_workspace()
            workflow.make_grids()
            vr.prepare()
            data = journal.load(vr.PHOTO_STATE)
            video_view = vr.mixed_view(data)
            _seed_deterministic_audio(mods, runtime, data, video_view, transcript['stub_audio_cues'])

            # Reload state after preparation.
            data = journal.load(vr.PHOTO_STATE)
            by_name = {Path(i['path']).name: i for i in data['items']}
            index = journal.load(runtime / 'grids' / 'index.json')
            num_by_name = {Path(by_name_item['path']).name: entry['number']
                           for entry in index
                           for by_name_item in (next(x for x in data['items'] if x['id'] == entry['id']),)}

            # Initialize a real curation run state.
            run_state = {
                'run': 'hero20261005',
                'scope': 'all',
                'desk': 'unified',
                'audio': True,
                'status': 'review',
                'started': time.time(),
                'updated': time.time(),
                'folder': root.name,
                'rows': {},
                'counts': {},
            }

            def sync_pending(final=False):
                pending = _inspect_pending(mods, run_state, final=final)
                if not pending and final:
                    run_state['status'] = 'ready'
                control.record_requirements(run_state, pending, final=final)
                return pending

            def claim_and_begin():
                pending = sync_pending()
                claimed = control.claim(runtime, run_state, pending)
                task_num = claimed['task']['number']
                begun = batch.begin(
                    run_state, task_num,
                    lambda st: _inspect_pending(mods, st),
                    cur.review_report,
                    None, None, None,
                )
                return task_num, begun, pending

            gate_receipts = {'passed_stages': [], 'rejected_adversarial_gates': []}

            def _state_snapshot():
                snap = {}
                for fname in ('scan-v5.json', 'video-review.json', 'events.json', 'event-map.json', 'review.json'):
                    p = runtime / fname
                    snap[fname] = _sha256_file(p) if p.is_file() else None
                return snap

            def record_adversarial(gate_id: str, fn):
                spec = adversarial_defs[gate_id]
                before_snap = _state_snapshot()
                try:
                    fn()
                except (ValueError, RuntimeError) as exc:
                    after_snap = _state_snapshot()
                    assert before_snap == after_snap, (
                        f'Adversarial gate {gate_id!r} mutated disk state on rejection: {before_snap} != {after_snap}'
                    )
                    msg = _redact_text(str(exc), root, runtime)
                    expected = spec['expected_error_substring']
                    if expected not in msg:
                        raise AssertionError(
                            f'Adversarial gate {gate_id!r} raised {msg!r}, expected substring {expected!r}'
                        )
                    gate_receipts['rejected_adversarial_gates'].append({
                        'id': gate_id,
                        'promise': spec['promise'],
                        'stage': spec['stage'],
                        'title': spec['title'],
                        'title_zh': spec['title_zh'],
                        'rejected': True,
                        'state_unchanged': True,
                        'error': msg,
                    })
                    return msg
                raise AssertionError(f'Adversarial gate {gate_id!r} unexpectedly succeeded!')

            # --- Stage 2: Photos batch (adversarial gates + golden submission) ---
            p_num, p_begun, _ = claim_and_begin()
            assert p_begun['requirement'] == 'photos', p_begun

            golden_photo_decisions = []
            for fname, spec in golden['photos'].items():
                golden_photo_decisions.append({
                    'numbers': [num_by_name[fname]],
                    'keep': spec['keep'],
                    'reason': spec['reason'],
                    'observations': list(spec['observations']),
                })
            golden_groups = [[num_by_name[f] for f in grp] for grp in golden['photo_groups']]

            # Adversarial 1: missing_photo_cell
            record_adversarial('missing_photo_cell', lambda: batch.submit(
                run_state, p_num,
                _write_temp_json(tmp_json, 'adv-missing-photo.json', {'decisions': golden_photo_decisions[:-1]}),
                lambda st: _inspect_pending(mods, st),
            ))

            # Adversarial 2: invalid_quality_observation
            bad_obs_decisions = [dict(row) for row in golden_photo_decisions]
            bad_obs_decisions[1] = dict(bad_obs_decisions[1], observations=[adversarial_defs['invalid_quality_observation']['invalid_tag']])
            record_adversarial('invalid_quality_observation', lambda: batch.submit(
                run_state, p_num,
                _write_temp_json(tmp_json, 'adv-bad-quality.json', {'decisions': bad_obs_decisions}),
                lambda st: _inspect_pending(mods, st),
            ))

            # Adversarial 7: stale_review_token (enable independent_review guard, send wrong token, then restore)
            run_state['independent_review'] = True
            record_adversarial('stale_review_token', lambda: batch.submit(
                run_state, p_num,
                _write_temp_json(tmp_json, 'adv-stale-token.json', {
                    'review_token': 'deadbeef00000000',
                    'decisions': golden_photo_decisions,
                }),
                lambda st: _inspect_pending(mods, st),
            ))
            run_state.pop('independent_review', None)

            # Golden photo submission
            batch.submit(
                run_state, p_num,
                _write_temp_json(tmp_json, 'golden-photos.json', {
                    'decisions': golden_photo_decisions,
                    'groups': golden_groups,
                }),
                lambda st: _inspect_pending(mods, st),
            )
            gate_receipts['passed_stages'].append({
                'stage': 'photos',
                'batch': p_num,
                'items_reviewed': len(golden_photo_decisions),
                'groups_recorded': len(golden_groups),
                'quality_observations_recorded': sum(1 for d in golden_photo_decisions if d['observations']),
            })

            # --- Stage 2b: Live Photo Best Moment (9-frame live-moments) + live_review ---
            live_num = num_by_name[golden['live_best_moment']['file']]
            cur_data = journal.load(vr.PHOTO_STATE)
            moment_sheet = live_covers.agent_samples(cur_data, live_num, None)
            best_frame = moment_sheet['frames'][-2]  # Peak smile frame in latter half of IMG_0005.mov
            live_covers.agent_samples(
                cur_data, live_num,
                (moment_sheet['motion'], best_frame, golden['live_best_moment']['reason']),
            )
            journal.save(vr.PHOTO_STATE, cur_data)
            gate_receipts['passed_stages'].append({
                'stage': 'live_moments',
                'photo': golden['live_best_moment']['file'],
                'sampled_frames': len(moment_sheet['frames']),
                'suggested_frame': best_frame,
                'original_untouched': True,
            })

            lr_num, lr_begun, _ = claim_and_begin()
            assert lr_begun['requirement'] == 'live_review', lr_begun
            lr_items = []
            for row in lr_begun['items']:
                fname = Path(next(x['path'] for x in data['items'] if x['id'] == row['id'])).name
                spec = golden['live_review'].get(fname)
                if spec and row.get('cues'):
                    lr_items.append({
                        'number': row['number'],
                        'cue': row['cues'][0]['id'],
                        'verdict': spec['verdict'],
                        'reason': spec['reason'],
                    })
                else:
                    lr_items.append({'number': row['number'], 'cue': None})
            batch.submit(
                run_state, lr_num,
                _write_temp_json(tmp_json, 'golden-live-review.json', {'items': lr_items}),
                lambda st: _inspect_pending(mods, st),
            )
            gate_receipts['passed_stages'].append({
                'stage': 'live_review',
                'batch': lr_num,
                'items_reviewed': len(lr_items),
            })

            # --- Stage 2c: Finish (adversarial unverified_finish -> real group & boundary checks -> finish) ---
            f_num, f_begun, _ = claim_and_begin()
            assert f_begun['requirement'] == 'finish', f_begun

            # Adversarial 3: unverified_finish
            record_adversarial('unverified_finish', lambda: batch.submit(
                run_state, f_num, None, lambda st: _inspect_pending(mods, st),
            ))

            # Submit real scene_coherence + scene_separations for all pending checks.
            coherence_done = 0
            separations_done = 0
            while True:
                checks = workflow.review_checks(journal.load(vr.PHOTO_STATE))
                if not checks['groups'] and not checks['edges']:
                    break
                patch_payload = {}
                if checks['groups']:
                    patch_payload['scene_coherence'] = [
                        {
                            'numbers': grp,
                            'subject': '公园草坪单人肖像连拍',
                            'continuity': '同一人物在同一草坪机位连续拍摄 3 张。',
                        }
                        for grp in checks['groups'][:10]
                    ]
                    coherence_done += len(patch_payload['scene_coherence'])
                if checks['edges']:
                    patch_payload['scene_separations'] = [
                        {
                            'numbers': edge['numbers'],
                            'reason': '拍摄主体、构图或场景位置发生变化，属于独立画面。',
                        }
                        for edge in checks['edges'][:10]
                    ]
                    separations_done += len(patch_payload['scene_separations'])
                merge_review.merge(patch_payload)

            # Re-claim/begin finish now that checks are clear and submit finish without a file.
            f_num, f_begun, _ = claim_and_begin()
            assert f_begun['requirement'] == 'finish', f_begun
            batch.submit(run_state, f_num, None, lambda st: _inspect_pending(mods, st))
            gate_receipts['passed_stages'].append({
                'stage': 'finish',
                'batch': f_num,
                'scene_coherence_checked': coherence_done,
                'scene_separations_checked': separations_done,
            })

            # --- Stage 3: Video batches (adversarial speech/highlight gates + golden video reviews) ---
            videos_reviewed = []
            while True:
                pending = sync_pending()
                if 'video' not in pending:
                    break
                v_num, v_begun, _ = claim_and_begin()
                assert v_begun['requirement'] == 'video', v_begun
                clip_info = v_begun['video']
                # Pre-build real evidence sheets (grid_image, detail_id, detail_frames) exactly like curation.py!
                batch.prepare_video_evidence(v_begun, lambda: None)
                ev = clip_info['evidence']
                vid_item = next(x for x in vr.read()['items'] if x['id'] == clip_info['id'])
                vname = Path(vid_item['path']).name
                vspec = golden['videos'][vname]
                dur = clip_info['duration']

                if vname == 'VID_0010.mp4':
                    # Adversarial 4: truncated_speech_clip (cuts off S1 "生日快乐" 4.2..6.2 at 5.0s!)
                    adv4 = adversarial_defs['truncated_speech_clip']
                    trunc_payload = {
                        'decision': {
                            'recommendation': 'keep', 'event': vspec['event'],
                            'reason': vspec['reason'], 'highlight': None,
                            'highlight_note': 'Testing speech gate',
                        },
                        'selection': {
                            'retention': {'mode': 'excerpts', 'reason': 'Truncated speech test'},
                            'picks': [{
                                'at': adv4['cut_at'], 'end': adv4['cut_end'],
                                'kind': 'speech', 'sources': ['speech'],
                                'cues': ['S1'],
                                'reason': '截断了一半对白', 'use': '测试',
                            }],
                        },
                        'overview': {
                            'summary': vspec['summary'],
                            'moments': [{'pick': 'D1', 'at': 4.5, 'label': '祝福'}],
                            'sections': [{'at': 0, 'end': dur, 'speed': 'normal', 'label': '全片'}],
                        },
                    }
                    record_adversarial('truncated_speech_clip', lambda: batch.submit(
                        run_state, v_num,
                        _write_temp_json(tmp_json, 'adv-truncated-speech.json', trunc_payload),
                        lambda st: _inspect_pending(mods, st),
                    ))

                    # Adversarial 5: under_evidenced_motion_highlight (real detail_id + real frame, but <3 frames for motion:True)
                    assert ev.get('detail_id'), 'Expected prepared detail_id for VID_0010.mp4'
                    adv_dframes = [f for f in ev.get('detail_frames', []) if 4.0 <= f['at'] < 7.0]
                    assert len(adv_dframes) >= 1, 'Expected at least 1 detail frame inside [4.0, 7.0) for VID_0010.mp4'
                    under_payload = {
                        'decision': {
                            'recommendation': 'keep', 'event': vspec['event'],
                            'reason': vspec['reason'], 'highlight': None,
                            'highlight_note': 'Testing 3-frame motion gate',
                        },
                        'selection': {
                            'retention': {'mode': 'excerpts', 'reason': 'Under-evidenced motion pick'},
                            'picks': [{
                                'at': 4.0, 'end': 7.0, 'kind': 'narrative',
                                'sources': ['visual'], 'detail': ev['detail_id'],
                                'frames': [adv_dframes[0]['id']], 'motion': True,
                                'reason': '仅引用 1 帧的高光动作精选', 'use': '测试',
                            }],
                        },
                        'overview': {
                            'summary': vspec['summary'],
                            'moments': [{'pick': 'D1', 'at': 5.0, 'label': '高光'}],
                            'sections': [{'at': 0, 'end': dur, 'speed': 'normal', 'label': '全片'}],
                        },
                    }
                    record_adversarial('under_evidenced_motion_highlight', lambda: batch.submit(
                        run_state, v_num,
                        _write_temp_json(tmp_json, 'adv-under-evidenced.json', under_payload),
                        lambda st: _inspect_pending(mods, st),
                    ))

                # Build valid golden video submission grounded in real prepared evidence.
                highlight_obj = None
                plan_events = (vid_item.get('segment_plan') or {}).get('events') or []
                avail_ids = {
                    f['id'] for f in (ev.get('grid_frames', []) + ev.get('extra_frames', []))
                    if isinstance(f, dict) and 'id' in f
                }
                if vspec.get('highlight_kind') and plan_events:
                    h0 = plan_events[0]
                    if len(h0.get('frames', [])) == 3 and all(fid in avail_ids for fid in h0['frames']):
                        highlight_obj = {
                            'id': h0['id'],
                            'frames': list(h0['frames']),
                            'phases': vspec['highlight_phases'],
                            'kind': vspec['highlight_kind'],
                            'reason': vspec['highlight_reason'],
                        }

                picks = []
                moments = []
                if vspec['retention_mode'] == 'excerpts' and vname == 'VID_0010.mp4':
                    # Use real detail frames inside [pick_at, pick_end) + real S1 cue!
                    dframes = [f for f in ev.get('detail_frames', [])
                               if vspec['pick_at'] <= f['at'] < vspec['pick_end']]
                    pick_sources = ['speech']
                    pick_obj = {
                        'at': vspec['pick_at'],
                        'end': vspec['pick_end'],
                        'kind': vspec['pick_kind'],
                        'sources': pick_sources,
                        'cues': ['S1'],
                        'reason': vspec['pick_reason'],
                        'use': vspec['pick_use'],
                    }
                    if ev.get('detail_id') and len(dframes) >= 1:
                        pick_obj['sources'] = ['visual', 'speech']
                        pick_obj['detail'] = ev['detail_id']
                        pick_obj['frames'] = [dframes[0]['id']]
                    picks.append(pick_obj)
                    moments.append({'pick': 'D1', 'at': 5.0, 'label': '生日快乐'})

                golden_v_payload = {
                    'decision': {
                        'recommendation': vspec['recommendation'],
                        'event': vspec['event'],
                        'reason': vspec['reason'],
                        'highlight': highlight_obj,
                        'highlight_note': vspec['highlight_note'],
                    },
                    'selection': {
                        'retention': {'mode': vspec['retention_mode'], 'reason': vspec['retention_reason']},
                        'picks': picks,
                    },
                    'overview': {
                        'summary': vspec['summary'],
                        'moments': moments,
                        'sections': [{'at': 0, 'end': dur, 'speed': 'normal', 'label': vspec['event'][:22]}],
                    },
                }
                batch.submit(
                    run_state, v_num,
                    _write_temp_json(tmp_json, f'golden-video-{vname}.json', golden_v_payload),
                    lambda st: _inspect_pending(mods, st),
                )
                videos_reviewed.append({
                    'file': vname,
                    'recommendation': vspec['recommendation'],
                    'retention_mode': vspec['retention_mode'],
                    'has_highlight': highlight_obj is not None,
                    'has_speech_pick': any('speech' in p.get('sources', []) for p in picks),
                })

            gate_receipts['passed_stages'].append({
                'stage': 'videos',
                'videos_reviewed': videos_reviewed,
            })

            # --- Stage 4: Events batch (adversarial oversplit gate + golden Day->Event->Scene->Moment) ---
            e_num, e_begun, _ = claim_and_begin()
            assert e_begun['requirement'] == 'events', e_begun
            ev_num_by_name = {row['name']: row['number'] for row in e_begun['items']}

            # Adversarial 6: oversplit_single_item_events
            oversplit_events = [
                {
                    'title': f'单独事件 {row["number"]}',
                    'summary': '过度拆分测试',
                    'idea': '单独一项',
                    'scenes': [{'title': '单帧', 'numbers': [row['number']], 'advice': '拆分测试'}],
                }
                for row in e_begun['items']
            ]
            record_adversarial('oversplit_single_item_events', lambda: batch.submit(
                run_state, e_num,
                _write_temp_json(tmp_json, 'adv-oversplit-events.json', {'events': oversplit_events}),
                lambda st: _inspect_pending(mods, st),
            ))

            # Golden event plan
            golden_events = []
            for ev_spec in golden['events']:
                ev_obj = {
                    'title': ev_spec['title'],
                    'summary': ev_spec['summary'],
                    'scenes': [
                        {
                            'title': sc['title'],
                            'numbers': [ev_num_by_name[f] for f in sc['files']],
                            'advice': sc['advice'],
                        }
                        for sc in ev_spec['scenes']
                    ],
                }
                if ev_spec.get('daily'):
                    ev_obj['daily'] = True
                else:
                    ev_obj['idea'] = ev_spec['idea']
                golden_events.append(ev_obj)

            batch.submit(
                run_state, e_num,
                _write_temp_json(tmp_json, 'golden-events.json', {'events': golden_events}),
                lambda st: _inspect_pending(mods, st),
            )
            gate_receipts['passed_stages'].append({
                'stage': 'events',
                'batch': e_num,
                'events_created': len(golden_events),
                'daily_events': sum(1 for e in golden_events if e.get('daily')),
                'screenshot_excluded': 'Screenshot_2026-10-05.png' not in ev_num_by_name,
            })

            # Final verification gate: must reach completed == True, verification.result == 'passed', pending_count == 0.
            final_pending = sync_pending(final=True)
            assert final_pending == {}, f'Unexpected remaining work: {final_pending}'
            assert control.verified(run_state), f'Run failed final verification: {run_state}'

            # Check GPS cluster distance using real event_desk.haversine_km.
            gps_km = round(ed.haversine_km(
                {'lat': hero_generator.GPS_PARK[0], 'lon': hero_generator.GPS_PARK[1]},
                {'lat': hero_generator.GPS_BIRTHDAY[0], 'lon': hero_generator.GPS_BIRTHDAY[1]},
            ), 2)

            # Verify zero writes to user originals (only launcher file may be added at root)!
            originals_after = {
                name: _sha256_file(root / name) for name in originals_before
            }
            assert originals_before == originals_after, 'Original media files were modified!'
            extra_root_files = {p.name for p in root.iterdir() if p.is_file()} - set(originals_before)
            assert extra_root_files <= {'选片台.command', '选片台.cmd'}, f'Unexpected root files: {extra_root_files}'

            # Collect final saved state summary (strictly privacy-redacted, zero local paths).
            final_state = journal.load(vr.PHOTO_STATE)
            final_manifest = json.loads((root / '.photo-curator' / 'manifest.json').read_text(encoding='utf-8'))
            final_slot = json.loads((runtime / 'storage.json').read_text(encoding='utf-8'))
            quality_by_file = {
                Path(i['path']).name: i['observations']
                for i in final_state['items'] if i.get('observations')
            }
            verify_summary = {
                'schema_version': 1,
                'fixture': 'sunny-park-and-birthday',
                'rubric': 'curation-v3',
                'storage_slot': '.photo-curator/v2.1/',
                'root_schema_version': final_manifest['root_schema_version'],
                'slot_schema_version': final_slot['schema_version'],
                'completed': True,
                'may_finish': True,
                'verification': {
                    'result': run_state['verification']['result'],
                    'pending_count': run_state['verification']['pending_count'],
                },
                'originals_total': len(originals_before),
                'originals_untouched': originals_before == originals_after,
                'media_counts': {
                    'photos': sum(1 for i in final_state['items'] if i['kind'] == 'photo'),
                    'live_photos_paired': sum(1 for i in final_state['items'] if i['kind'] == 'photo' and i.get('paired_id')),
                    'sidecars': sum(1 for i in final_state['items'] if i['kind'] == 'sidecar'),
                    'videos': sum(1 for i in final_state['items'] if i['kind'] == 'video'),
                    'screenshots_in_other': sum(1 for i in final_state['items'] if i['kind'] == 'screenshot'),
                },
                'photo_review': {
                    'reviewed_count': len(final_state.get('visually_reviewed', [])),
                    'kept': sum(1 for i in final_state['items'] if i['kind'] == 'photo' and i.get('recommendation') is True),
                    'discarded': sum(1 for i in final_state['items'] if i['kind'] == 'photo' and i.get('recommendation') is False),
                    'quality_observations': quality_by_file,
                    'scene_coherence_checked': coherence_done,
                    'scene_separations_checked': separations_done,
                },
                'live_photo': {
                    'file': golden['live_best_moment']['file'],
                    'best_moment_suggested_frame': best_frame,
                    'sound_verdict': golden['live_review']['IMG_0005.jpg']['verdict'],
                    'original_untouched': True,
                },
                'video_review': videos_reviewed,
                'events': {
                    'gps_cluster_separation_km': gps_km,
                    'event_count': len(golden_events),
                    'titles': [e['title'] for e in golden_events],
                    'daily_snapshot_count': sum(1 for e in golden_events if e.get('daily')),
                    'screenshot_excluded': 'Screenshot_2026-10-05.png' not in ev_num_by_name,
                },
                'adversarial_gates_rejected': len(gate_receipts['rejected_adversarial_gates']),
            }

            grid_bytes = (runtime / 'grids' / 'grid-01.jpg').read_bytes()

            if out_evidence_dir is not None:
                out_dir = Path(out_evidence_dir).resolve()
                out_dir.mkdir(parents=True, exist_ok=True)
                (out_dir / 'grid-01.jpg').write_bytes(grid_bytes)

                receipts_text = json.dumps(gate_receipts, ensure_ascii=False, indent=2) + '\n'
                summary_text = json.dumps(verify_summary, ensure_ascii=False, indent=2) + '\n'
                for label, body in (('gate-receipts.json', receipts_text), ('verify-summary.json', summary_text)):
                    if PRIVATE_LEAK_RE.search(body):
                        raise RuntimeError(f'Privacy redaction failed on {label}: {PRIVATE_LEAK_RE.search(body).group(0)}')

                (out_dir / 'gate-receipts.json').write_text(receipts_text, encoding='utf-8')
                (out_dir / 'verify-summary.json').write_text(summary_text, encoding='utf-8')

                artifacts = [
                    {'file': 'grid-01.jpg', 'bytes': len(grid_bytes)},
                    {'file': 'gate-receipts.json', 'bytes': len(receipts_text.encode('utf-8'))},
                    {'file': 'verify-summary.json', 'bytes': len(summary_text.encode('utf-8'))},
                ]
                artifacts.extend(_screenshot_artifacts(out_dir))
                ledger = {
                    'schema_version': 1,
                    'product': 'is-photo-curator-v2.1',
                    'fixture': 'sunny-park-and-birthday',
                    'provenance': {
                        'hero_sample_sha256': _sha256_file(SCRIPTS_DIR / 'hero_sample.py'),
                        'hero_generator_sha256': _sha256_file(FIXTURES_DIR / 'hero_generator.py'),
                        'hero_transcript_sha256': _sha256_file(FIXTURES_DIR / 'hero_transcript.json'),
                        'runtime_sha256': _sha256_file(EXAMPLE_DIR / 'skill' / 'is-photo-curator' / 'references' / 'runtime.sha256'),
                        'promise_registry_sha256': _sha256_file(PROMISES_DIR / 'registry.json'),
                    },
                    'artifacts': artifacts,
                }
                ledger_text = json.dumps(ledger, ensure_ascii=False, indent=2) + '\n'
                if PRIVATE_LEAK_RE.search(ledger_text):
                    raise RuntimeError('Privacy redaction failed on ledger.json')
                (out_dir / 'ledger.json').write_text(ledger_text, encoding='utf-8')

            return {
                'verify_summary': verify_summary,
                'gate_receipts': gate_receipts,
                'grid_bytes_len': len(grid_bytes),
            }
        finally:
            restore()


def main():
    parser = argparse.ArgumentParser(description='Generate privacy-redacted Hero Fixture runtime evidence.')
    parser.add_argument('--out', default=str(DEFAULT_OUT), help='Output directory for evidence artifacts')
    args = parser.parse_args()
    result = run_hero_replay(Path(args.out))
    print(json.dumps({
        'out': str(Path(args.out).resolve()),
        'grid_bytes': result['grid_bytes_len'],
        'adversarial_gates_rejected': result['verify_summary']['adversarial_gates_rejected'],
        'verification': result['verify_summary']['verification'],
    }, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
