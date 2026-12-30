"""Unified local workbench server for Photo Curator v2.

One HTML shell, orthogonal curation lenses & filters, always-live Curated Library,
and non-locking cleanup (OS Trash or user-deletable outbox).
"""
import argparse
import http.server
import json
import os
import re
import secrets
import subprocess
import sys
import threading
import time
import webbrowser
from urllib.parse import parse_qs, urlparse

import burst_gif
import curation_control
import scan_issue
import cleanup
import feedback
import journal
import live_preview
import operations
import scan
from platform_io import (
    APP_PROTOCOL, SHARED_ASSETS, STATE_FILENAME, WINDOWS,
    Path, active_v1_round, file_lock, is_link, open_folder, staged_file, workspace_root,
)

HERE = Path(__file__).resolve().parent
ROOT = workspace_root(HERE)
STATE = HERE / STATE_FILENAME
ASSETS = HERE / SHARED_ASSETS
REVISION_FILE = HERE / 'package.revision'
LOADED_REVISION = REVISION_FILE.read_text() if REVISION_FILE.is_file() else None
LOCK = threading.RLock()
TOKEN = secrets.token_urlsafe(32)
PROGRESS_VIEW = (None, 0)
UPGRADE_KEY = secrets.token_hex(16)

STATIC_ASSETS = frozenset({
    'workbench.css', 'workbench.js', 'audio-pass.js', 'sound-panel.js', 'sound-example.wav', 'icon.svg', 'innosage-mark.png',
    'next-video.css', 'next-video.js',
    'highlights.css', 'highlights.js',
    'activity.css', 'activity.js',
    'feedback.css', 'feedback.js', 'feedback-picker.css', 'feedback-picker.js',
    'review-help.js', 'diagnostics.js',
})


def _root_readable():
    try:
        with os.scandir(ROOT):
            return True
    except OSError:
        return False


def video_api():
    try:
        import video_review
    except (ImportError, SyntaxError) as error:
        raise RuntimeError('视频选片模块不可用，请检查安装。') from error
    return video_review


def attach_live_advice(data):
    if any(item['kind'] == 'live_attachment' and not item.get('cleared') for item in data.get('items', [])):
        try:
            import video_context
            video_context.attach_live(data)
        except (ImportError, SyntaxError):
            pass


def set_selection(item, selection, edited):
    item['selection'] = selection
    item['user_modified'] = edited
    item.pop('user_hold', None)
    item.pop('selection_before_hold', None)


def set_hold(item, hold):
    if hold and not item.get('user_hold'):
        item['selection_before_hold'] = item.get('selection', True)
        item['selection'] = True
        item['user_hold'] = True
    elif not hold and item.pop('user_hold', False):
        item['selection'] = item.pop('selection_before_hold', True)


def build_workbench_payload():
    """Assemble the complete unified v2 workbench payload in one read."""
    import event_desk
    import highlights
    import video_context
    import video_jobs

    issue = scan_issue.current(HERE, curation_control.snapshot(HERE))
    if issue:
        return dict(status='blocked', scan_issue=scan_issue.describe(issue),
                    curating=journal.event_run(HERE), analysis=dict(complete=False))
    folder = ROOT.name
    v1_guard = active_v1_round(ROOT)
    scan_progress = event_desk.initial_scan()
    if scan_progress is not None:
        return {
            'folder': folder, 'status': 'scanning', 'initial_scan': scan_progress,
            'v1_guard': v1_guard,
        }
    if not STATE.is_file():
        return {
            'folder': folder, 'status': 'not_started', 'v1_guard': v1_guard,
            'events': [], 'items': [], 'extras': {}, 'counts': {},
            'duplicates': {
                'photo_groups': [], 'video_groups': [], 'total_groups': 0,
                'grouped_photo_count': 0, 'unique_photo_count': 0,
                'grouped_video_count': 0, 'unique_video_count': 0,
            },
            'gps': {'tagged_count': 0, 'cluster_count': 0, 'clusters': []},
        }

    with LOCK:
        data = journal.load(STATE)
        reconcile_info = cleanup.reconcile_outbox(HERE, data)
        if reconcile_info['changed']:
            journal.save(STATE, data)

    if data.get('status') not in ('awaiting_visual_review', 'adjusting', 'organized'):
        return {
            'folder': folder, 'status': data.get('status', 'scanning'),
            'done': data.get('done', 0), 'total': data.get('total', 0),
            'errors': data.get('errors', []), 'v1_guard': v1_guard,
        }

    # Snapshot before reading coverage so a terminal job cannot carry pre-commit counts.
    audio_job = video_jobs.audio_status()
    raw_video_view = video_api().mixed_view(data)
    cleanup_plan = cleanup.plan(data, raw_video_view, include_tidy=False)
    cleanup_plan_tidy = cleanup.plan(data, raw_video_view, include_tidy=True)
    # desk removes saved video rows from its response. Keep them available
    # locally for usage estimates on reviews that predate segment plans.
    desk = event_desk.desk(data.copy())
    video_desk = desk.get('video') or {'items': [], 'groups': [], 'status': 'empty'}
    video_desk['preparation'] = video_jobs.status()

    state_data = desk.get('state') or data
    active_items = [i for i in state_data.get('items', []) if not i.get('cleared')]
    cleared_count = sum(1 for i in state_data.get('items', []) if i.get('cleared'))

    # Enrich dates on active photo/screenshot/unverified items
    highlights.add_dates({'items': active_items}, {})

    photos = [i for i in active_items if i['kind'] == 'photo']
    videos = video_desk.get('items', [])
    videos_by_id = {v['id']: v for v in videos}
    extras = desk.get('extras', {})
    other_ids = (
        list(extras.get('screenshot', []))
        + list(extras.get('screen', []))
        + list(extras.get('video_unverified', []))
    )

    # Counts across active media (include unprepared independent videos too!)
    screen_set = set(extras.get('screen', []))
    raw_videos = [
        i for i in active_items
        if i['kind'] == 'video' and not i.get('paired_id') and i['id'] not in screen_set
    ]
    non_screen_videos = [
        videos_by_id.get(i['id']) or {
            'id': i['id'], 'path': i['path'], 'name': Path(i['path']).name,
            'size': i.get('size', 0), 'sha256': i.get('sha256', ''),
            'recorded_at': i.get('recorded_at', ''), 'recorded_source': i.get('recorded_source', ''),
            'unprepared': True, 'reason': i.get('reason', '等待准备视频预览'),
        }
        for i in raw_videos
    ]
    keep_photos = sum(1 for p in photos if p.get('selection', True) and not p.get('user_hold'))
    discard_photos = sum(1 for p in photos if p.get('selection') is False and not p.get('user_hold'))
    hold_photos = sum(1 for p in photos if p.get('user_hold'))

    keep_videos = sum(1 for v in non_screen_videos if not v.get('unprepared') and video_api().effective(v) == 'keep')
    discard_videos = sum(1 for v in non_screen_videos if not v.get('unprepared') and video_api().effective(v) == 'discard')
    hold_videos = sum(1 for v in non_screen_videos if v.get('unprepared') or video_api().effective(v) == 'review')

    active_by_id = {i['id']: i for i in active_items}

    def is_active_live(photo):
        pair = active_by_id.get(photo.get('paired_id'))
        return bool(pair and pair.get('kind') == 'live_attachment' and pair.get('paired_id') == photo['id'])

    live_count = sum(1 for p in photos if is_active_live(p))
    live_sound_count = sum(
        1 for p in photos
        if is_active_live(p) and (p.get('live_sound_advice') or p.get('live_sound_keep'))
    )
    video_highlight_count = sum(
        1 for v in non_screen_videos
        if (v.get('discovery') or {}).get('picks')
        or ((v.get('segments') or {}).get('highlight') or {}).get('source') == 'visual'
    )
    unviewed_events = sum(1 for e in desk.get('events', []) if not e.get('seen'))

    try:
        lib = highlights.index(by_event=True)
        library_count = lib.get('total_tiles', 0)
    except Exception:
        library_count = keep_photos + keep_videos

    audio = dict(video_context.capabilities(), enabled=curation_control.audio_enabled(HERE))
    audio['videos'] = video_context.coverage(
        (videos_by_id.get(i['id'], {}) for i in active_items
         if i['kind'] == 'video' and not i.get('paired_id')), caps=audio, annotate=True)
    audio['live'] = video_context.coverage(video_context._pairs(state_data), live=True, caps=audio, annotate=True)
    audio['live']['protected'] = sum(bool(p.get('live_sound_keep')) for p in photos if is_active_live(p))
    audio['live']['listen'] = live_sound_count - audio['live']['protected']

    curating = journal.event_run(HERE)
    report = None
    if not curating:
        try:
            import curation
            receipt = curation.load()
            if receipt.get('status') == 'ready' and receipt.get('timing'):
                from curation_diagnostics import video_history
                report = {k: receipt.get(k) for k in ('timing', 'rows', 'status', 'counts', 'run', 'media_overlap')}
                report['video_history'] = video_history(HERE,receipt)
        except (OSError, ValueError, TypeError, AttributeError):
            pass

    import review_help
    review_summary = review_help.build_review_summary(
        state_data=data, video_view=video_desk, desk=desk,
    )

    return {
        'folder': folder,
        'status': state_data.get('status', 'awaiting_visual_review'),
        'v1_guard': v1_guard,
        'errors': state_data.get('errors', []),
        'events': desk.get('events', []),
        'grouping': desk.get('grouping', {}),
        'duplicates': desk.get('duplicates', {}),
        'gps': desk.get('gps', {'tagged_count': 0, 'cluster_count': 0, 'clusters': []}),
        'extras': extras,
        'items': active_items,
        'groups': state_data.get('groups', []),
        'bursts': state_data.get('bursts', []),
        'video': video_desk,
        'cleared_count': cleared_count,
        'display_pending': desk.get('display_pending', 0),
        'can_assign': desk.get('can_assign', False),
        'clip_holds': desk.get('clip_holds', {}),
        'clip_reasons': desk.get('clip_reasons', {}),
        'assignable': desk.get('assignable', {}),
        'coverage': desk.get('coverage', {}),
        'token': desk.get('token', ''),
        'curating': curating,
        'report': report,
        'review_summary': review_summary,
        'analysis': {
            'complete': bool(state_data.get('analysis_complete')),
            'strength': state_data.get('review_strength') or state_data.get('desired_strength', 'smart'),
            'desired_strength': state_data.get('desired_strength', 'smart'),
        },
        'windows': WINDOWS,
        'audio': audio,
        'audio_job': audio_job,
        'counts': {
            'all': len(photos) + len(non_screen_videos) + len(other_ids),
            'curatable': len(photos) + len(non_screen_videos),
            'photos': len(photos),
            'videos': len(non_screen_videos),
            'other': len(other_ids),
            'keep': keep_photos + keep_videos,
            'discard': discard_photos + discard_videos,
            'hold': hold_photos + hold_videos,
            'keep_photos': keep_photos,
            'discard_photos': discard_photos,
            'hold_photos': hold_photos,
            'keep_videos': keep_videos,
            'discard_videos': discard_videos,
            'hold_videos': hold_videos,
            'live': live_count,
            'live_sound': live_sound_count,
            'video_highlights': video_highlight_count,
            'unviewed_events': unviewed_events,
            'library_count': library_count,
        },
        'cleanup': {
            'token': cleanup_plan['token'],
            'token_with_tidy': cleanup_plan_tidy['token'],
            'discard_primary_count': cleanup_plan['discard_primary_count'],
            'discard_file_count': cleanup_plan['discard_file_count'],
            'discard_sidecar_count': cleanup_plan.get('discard_sidecar_count', 0),
            'discard_bytes': cleanup_plan['discard_bytes'],
            'kept_photos': cleanup_plan['kept_photos'],
            'kept_videos': cleanup_plan['kept_videos'],
            'kept_total': cleanup_plan['kept_total'],
            'held_count': cleanup_plan['held_count'],
            'unverified_count': cleanup_plan['unverified_count'],
            'screenshot_count': cleanup_plan['screenshot_count'],
            'screen_video_count': cleanup_plan['screen_video_count'],
            'undo': reconcile_info['undo'],
            'last_cleanup': state_data.get('last_cleanup'),
        },
    }


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def send_bytes(self, status, body, content_type='application/json; charset=utf-8'):
        self.send_response(status)
        self.send_header('Content-Type', content_type)
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Content-Length', str(len(body)))
        try:
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            self.close_connection = True

    def respond(self, status, obj):
        return self.send_bytes(status, json.dumps(obj, ensure_ascii=False).encode())

    def stream_live(self, photo_id):
        if len(photo_id) != 20 or any(c not in '0123456789abcdef' for c in photo_id):
            return self.send_error(404)
        data = journal.load(STATE)
        byid = {x.get('id'): x for x in data['items']}
        photo = byid.get(photo_id)
        video = byid.get(photo.get('paired_id')) if photo else None
        if (not photo or photo.get('kind') != 'photo' or photo.get('cleared')
                or not video or video.get('kind') != 'live_attachment'
                or video.get('cleared') or video.get('paired_id') != photo_id):
            return self.send_error(404)
        path = Path(video['path'])
        journal.check_parents(path)
        if path.is_symlink() or not path.is_file():
            return self.send_error(404)
        return self.stream_mp4(live_preview.preview(path, video['id'], video.get('sha256')))

    def stream_mp4(self, path):
        with open(path, 'rb') as f:
            total = os.fstat(f.fileno()).st_size
            if total <= 0:
                return self.send_error(404)
            start, end = 0, total - 1
            header = self.headers.get('Range')
            if header:
                match = re.fullmatch(r'bytes=(\d*)-(\d*)', header.strip())
                if not match or not any(match.groups()):
                    return self.send_error(416)
                left, right = match.groups()
                if not left:
                    length = int(right)
                    if length <= 0:
                        return self.send_error(416)
                    start = max(total - length, 0)
                else:
                    start = int(left)
                    end = min(int(right), total - 1) if right else total - 1
                if start >= total or end < start:
                    return self.send_error(416)
            self.send_response(206 if header else 200)
            self.send_header('Content-Type', 'video/mp4')
            self.send_header('Accept-Ranges', 'bytes')
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Content-Length', str(end - start + 1))
            if header:
                self.send_header('Content-Range', 'bytes %d-%d/%d' % (start, end, total))
            self.end_headers()
            f.seek(start)
            remaining = end - start + 1
            try:
                while remaining:
                    block = f.read(min(131072, remaining))
                    if not block:
                        break
                    self.wfile.write(block)
                    remaining -= len(block)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass

    def send_page(self, page):
        diagnostics = (ASSETS / 'diagnostics.js').read_bytes()
        help_script = (ASSETS / 'review-help.js').read_bytes()
        page = page.replace(b'</head>', b'<script>' + diagnostics + b'\n' + help_script + b'</script></head>', 1)
        return self.send_bytes(200, page, 'text/html; charset=utf-8')

    def do_GET(self):
        parts = urlparse(self.path)
        path = parts.path
        base = '/' + TOKEN + '/'
        if path == base:
            query = parse_qs(parts.query, keep_blank_values=True)
            inventory = False
            run = None
            if 'curating' not in query:
                try:
                    import event_desk
                    run = journal.event_run(HERE)
                    inventory = not run and event_desk.initial_scan() is not None
                except (OSError, ValueError, TypeError):
                    return self.send_error(503)
                if run and query.get('tab') != ['library']:
                    self.send_response(302)
                    self.send_header('Location', base + '?curating=' + run)
                    self.send_header('Cache-Control', 'no-store')
                    self.end_headers()
                    return
            if 'curating' in query or inventory:
                header = (ASSETS / 'workbench.html').read_bytes().split(b'</header>', 1)[0] + b'</header>'
                header = header.replace(b'data-v2 data-events', b'data-v2 data-events data-curating', 1)
                page = header + (ASSETS / 'curation.html').read_bytes().replace(
                    b'<script src="activity.js"></script>',
                    b'<script>' + (ASSETS / 'activity.js').read_bytes() + b'</script>',
                )
                return self.send_page(page)
            page = (ASSETS / 'workbench.html').read_bytes()
            return self.send_page(page)

        if path == base + 'audio-status':
            import video_context
            try:
                return self.respond(200, dict(video_context.capabilities(), enabled=curation_control.audio_enabled(HERE)))
            except (OSError, ValueError, RuntimeError):
                return self.respond(503, {'error': '暂时无法检查声音能力。'})

        if path == base + 'workbench':
            try:
                return self.respond(200, build_workbench_payload())
            except (ValueError, RuntimeError, OSError, TypeError, KeyError) as exc:
                return self.respond(409, {'error': '暂时无法读取工作台：' + str(exc)})

        if path == base + 'events':
            try:
                return self.respond(200, build_workbench_payload())
            except (ValueError, RuntimeError, OSError, TypeError, KeyError) as exc:
                return self.respond(409, {'error': '暂时无法读取事件：' + str(exc)})

        if path == base + 'highlights':
            import highlights
            try:
                return self.respond(200, highlights.index(by_event=True))
            except (ValueError, RuntimeError, OSError, TypeError, KeyError) as exc:
                return self.respond(409, {'error': '暂时无法读取精选素材库：' + str(exc)})

        if path == base + 'review-help':
            import review_help
            try:
                return self.respond(200, review_help.status())
            except (OSError, RuntimeError, ValueError, TypeError, KeyError):
                return self.respond(409, {})

        if path == base + 'event-run':
            try:
                import video_jobs
                return self.respond(200, {'run': journal.event_run(HERE), 'preview': video_jobs.local_active(),
                                          'audio_job': video_jobs.audio_status()})
            except (OSError, ValueError, TypeError):
                return self.respond(503, {})

        if path == base + 'curation-progress':
            global PROGRESS_VIEW
            import curation
            query = parse_qs(parts.query)
            try:
                progress = curation.load()
                key = progress.get('run')
                if not key or [key] != query.get('run', query.get('peek')):
                    return self.respond(410, {'run': journal.event_run(HERE),
                                              'error': '已开始新一轮筛选，请查看最新的进度页。'})
                if 'peek' in query:
                    latest, stamp = PROGRESS_VIEW
                    return self.respond(200, dict(listening=latest == key and time.monotonic() - stamp < 12))
                PROGRESS_VIEW = (key, time.monotonic())
                issue = scan_issue.current(HERE, progress)
                if issue:
                    return self.respond(200, dict(run=key, now=time.time(), status='blocked',
                                                  scan_issue=scan_issue.describe(issue),
                                                  rows=dict(scan=dict(status='error', failed=1))))
                curation.project_progress(progress)
                progress.pop('usage_record', None)
                progress.pop('review_owner', None)
                progress.pop('superseded_owners', None)
                progress.pop('last_receipt', None)
                progress['workspace'] = str(ROOT)
                from curation_diagnostics import video_history
                return self.respond(200, dict(progress, now=time.time(), video_history=video_history(HERE,progress)))
            except (OSError, ValueError, RuntimeError):
                return self.respond(503, {'error': '正在重新读取进度。'})

        if path == base + 'event-activity' or path.startswith(base + 'event-clip/'):
            import event_desk
            try:
                if path.startswith(base + 'event-clip/'):
                    clip = event_desk.live_clip(path[len(base + 'event-clip/'):])
                    return self.stream_mp4(clip) if clip else self.send_error(404)
                query = parse_qs(parts.query)
                assessed = None
                if 'run' in query:
                    import curation
                    state = curation.load()
                    if query['run'] != [state.get('run')]:
                        return self.respond(410, {})
                    if state.get('pipeline'):
                        curation.project_progress(state)
                    assessed = state.get('reviewed_videos', [])
                    activity = [state['run'], assessed, *(state['rows'].get(k, {}).get('done') for k in ('poster', 'preview'))]
                else:
                    import video_jobs
                    job = video_jobs.status()
                    activity = [job.get(k) for k in ('job', 'phase', 'done', 'active')]
                result = event_desk.live_snapshot(query.get('since', [''])[0], activity, assessed)
                return self.respond(200, result)
            except (OSError, KeyError, ValueError, RuntimeError, TypeError):
                return self.respond(409, {})

        if path.startswith(base + 'library-export/'):
            import library_export
            entry = library_export.status(path[len(base + 'library-export/'):])
            return self.respond(200, entry) if entry else self.respond(404, {'error': '找不到这次导出记录。'})

        if path.startswith(base + 'event-movie/'):
            import event_movie
            request = re.fullmatch(r'event-movie/([a-f0-9]{40})(/preview\.mp4)?', path[len(base):])
            if not request:
                return self.send_error(404)
            try:
                if not request[2]:
                    return self.respond(200, event_movie.preview_status(request[1]))
                with event_movie.preview_file(request[1]) as output:
                    return self.stream_mp4(output)
            except ValueError as err:
                return self.respond(410, {'error': str(err)})

        if path == base + 'feedback':
            try:
                return self.respond(200, feedback.inbox())
            except (RuntimeError, OSError, ValueError, KeyError, TypeError):
                return self.respond(409, {'error': '暂时无法读取反馈，请刷新工作台。'})

        asset_name = path[len(base):] if path.startswith(base) else ''
        if asset_name in STATIC_ASSETS:
            asset_file = ASSETS / asset_name
            if not asset_file.is_file() or is_link(asset_file):
                return self.send_error(404)
            mime = ('text/css; charset=utf-8' if asset_name.endswith('.css')
                    else 'image/svg+xml' if asset_name.endswith('.svg')
                    else 'audio/wav' if asset_name.endswith('.wav')
                    else 'image/png' if asset_name.endswith('.png')
                    else 'text/javascript; charset=utf-8')
            return self.send_bytes(200, asset_file.read_bytes(), mime)

        if path.startswith(base + 'event-frame/'):
            import event_desk
            import video_jobs
            try:
                match = re.fullmatch(r'([0-9a-f]{20})/([0-9]|1[0-9]|2[01])', path[len(base + 'event-frame/'):])
                if match:
                    clip = video_jobs.status().get('clip')
                    if not clip:
                        import curation
                        state = curation.load()
                        if state.get('status') == 'review':
                            clip = state.get('clip')
                    frame = event_desk.live_frame(match[1], int(match[2]), clip)
                    if frame:
                        return self.send_bytes(200, frame, 'image/jpeg')
            except (OSError, ValueError, RuntimeError, KeyError, TypeError):
                pass
            return self.send_error(404)

        if path == base + 'video-progress':
            import video_jobs
            try:
                return self.respond(200, video_jobs.status())
            except (OSError, ValueError, RuntimeError):
                return self.respond(503, {'error': '正在同步视频进度。'})

        if path == base + 'video-state':
            try:
                video = video_api()
                import video_jobs
                progress = video_jobs.status()
                result = video.desk_state()
                result['preparation'] = progress if progress['active'] else video_jobs.status()
                return self.respond(200, result)
            except (ImportError, SyntaxError, RuntimeError, OSError, ValueError, KeyError, TypeError):
                return self.respond(409, {'error': '暂时无法读取视频审核记录。'})

        if path.startswith(base + 'video-waveform/'):
            segs = path[len(base + 'video-waveform/'):].split('/')
            if len(segs) != 2 or not re.fullmatch('[a-f0-9]{20}', segs[0]) or not re.fullmatch('[a-f0-9]{64}', segs[1]):
                return self.respond(404, dict(status='failed', duration=0, peaks=[], reason='视频标识无效。'))
            try:
                import video_waveform
                return self.respond(200, video_waveform.waveform(*segs))
            except (ImportError, RuntimeError, OSError, ValueError, KeyError, TypeError, OverflowError):
                return self.respond(409, dict(status='failed', duration=0, peaks=[], reason='预览已更新或不可用，请刷新。'))

        if path.startswith(base + 'video-asset/'):
            segments = path[len(base + 'video-asset/'):].split('/')
            if len(segments) == 2:
                try:
                    asset = video_api().asset(*segments)
                except (RuntimeError, OSError, ValueError, KeyError, TypeError, StopIteration, subprocess.SubprocessError):
                    return self.send_error(404)
                if asset:
                    if asset.suffix == '.mp4':
                        return self.stream_mp4(asset)
                    return self.send_bytes(200, asset.read_bytes(), 'image/jpeg')
            return self.send_error(404)

        if path == base + 'health':
            import fresh_review
            return self.respond(200, {
                'workspace': str(ROOT), 'protocol': APP_PROTOCOL, 'revision': LOADED_REVISION, 'upgrade_key': UPGRADE_KEY,
                'fresh_handoff': fresh_review.HANDOFF_VERSION, 'root_readable': _root_readable(),
            })

        if path.startswith(base + 'burst-gif/'):
            try:
                file = burst_gif.output_file(HERE, path[len(base + 'burst-gif/'):])
                if file.is_file():
                    return self.send_bytes(200, file.read_bytes(), 'image/gif')
            except (OSError, ValueError):
                pass
            return self.send_error(404)

        if path.startswith(base + 'event-preview/'):
            import event_desk
            try:
                asset = event_desk.preview(path[len(base + 'event-preview/'):])
                if asset:
                    return self.stream_mp4(asset)
                return self.send_error(404)
            except (OSError, ValueError, RuntimeError, KeyError, TypeError, StopIteration, subprocess.SubprocessError):
                return self.respond(422, {'error': '暂时无法播放此文件。'})

        if path.startswith(base + 'live-sound/'):
            import video_context
            try:
                lines = video_context.live_lines(path[len(base + 'live-sound/'):])
                return self.respond(200, lines)
            except (ValueError, KeyError, StopIteration, OSError, RuntimeError, TypeError):
                return self.respond(404, {'error': '请刷新后重新查看实况原声。'})

        if path.startswith(base + 'live/'):
            try:
                return self.stream_live(path[len(base + 'live/'):])
            except (ImportError, SyntaxError, OSError, ValueError, RuntimeError, KeyError, StopIteration, subprocess.SubprocessError):
                return self.respond(422, {'error': '实况预览暂时不可用。'})

        if path == base + 'state':
            try:
                if not STATE.exists():
                    return self.respond(200, {'status': 'not_started', 'items': [], 'groups': []})
                with LOCK:
                    data = journal.load(STATE)
                data.pop('feedback_threads', None)
                data.pop('video_review', None)
                attach_live_advice(data)
                return self.respond(200, data)
            except (OSError, ValueError, KeyError, RuntimeError) as e:
                return self.respond(500, {'error': str(e)})

        if path.startswith(base + 'live-still/'):
            import live_covers
            try:
                target = live_covers.frame_path(path[len(base + 'live-still/'):])
                if target.is_file() and journal.digest(target) == target.stem:
                    return self.send_bytes(200, target.read_bytes(), 'image/jpeg')
            except (ValueError, RuntimeError, OSError):
                pass
            return self.send_error(404)
        prefix = base + 'preview/'
        if path.startswith(prefix):
            name = path[len(prefix):]
            if len(name) == 20 and all(c in '0123456789abcdef' for c in name):
                img = HERE / 'previews' / (name + '.jpg')
                if img.is_symlink() or img.parent.is_symlink():
                    return self.send_error(404)
                if WINDOWS and img.is_file() and STATE.is_file():
                    try:
                        import preview_media
                        img = preview_media.thumbnail(journal.load(STATE), name, img)
                    except (OSError, RuntimeError, ValueError, KeyError, TypeError, StopIteration, subprocess.SubprocessError):
                        pass
                if img.is_file():
                    return self.send_bytes(200, img.read_bytes(), 'image/jpeg')
        self.send_error(404)

    def do_POST(self):
        if self.headers.get('Origin') != 'http://127.0.0.1:' + str(self.server.server_port):
            return self.send_error(403)
        base = '/' + TOKEN + '/'
        action = self.path[len(base):] if self.path.startswith(base) else ''
        video_action = action.removeprefix('video/') if action.startswith('video/') else None
        allowed = {
            'audio-setting', 'audio-fill', 'review-help', 'diagnostics', 'event-clip', 'event-progress', 'event-seen', 'event-edit',
            'event-movie', 'library-export', 'feedback', 'selection', 'selection_batch',
            'hold', 'reset', 'strength', 'open_folder', 'live_mode', 'live_mode_all',
            'live_moments', 'live_still', 'burst_export', 'video_kind', 'cleanup', 'cleanup-undo',
        }
        if video_action is None and action not in allowed:
            return self.send_error(404)
        try:
            size = int(self.headers.get('Content-Length', '0'))
            limit = 8 * 1024**2 if video_action == 'subtitles' or action in ('event-movie', 'library-export', 'event-edit') else 100000
            if not 0 < size < limit:
                return self.send_error(400)
            payload = json.loads(self.rfile.read(size))
            if not isinstance(payload, dict):
                return self.send_error(400)

            if action == 'live_moments':
                import base64
                import live_covers
                items = {i['id']:i for i in journal.load(STATE)['items']}
                photo = items[payload['id']]
                v = live_covers.motion_for(items, photo, payload.get('motion'))
                if 'frame' in payload:
                    raw = live_covers.jpeg(v, [payload['frame']])
                    return self.send_bytes(200, raw, 'image/jpeg')
                info, strip = live_covers.samples(v)
                original = ([photo['width'], photo['height']] if photo.get('width') and photo.get('height')
                            else live_covers.dimensions(photo['path']))
                return self.respond(200, dict(info, original=original,
                    strip=base64.b64encode(strip).decode('ascii')))

            if action == 'diagnostics':
                import curation_diagnostics
                if not isinstance(payload.get('events', []), list):
                    return self.send_error(400)
                try:
                    archive = curation_diagnostics.bundle(HERE, payload)
                except Exception:
                    return self.respond(503, {'error': '暂时无法生成诊断包。'})
                return self.send_bytes(200, archive, 'application/zip')

            return self._dispatch(action, video_action, payload)
        except (ValueError, KeyError, RuntimeError, OSError, TypeError, subprocess.SubprocessError) as exc:
            return self.respond(409, {'error': str(exc)})

    def _dispatch(self, action, video_action, payload):
        import video_jobs
        # Serialize acceptance with writes, including requests from other tabs. The worker
        # does not hold LOCK while decoding, so browsing and progress reads remain available.
        with LOCK:
            filling = video_jobs.audio_status()
            closing_preview = action == 'event-movie' and set(payload) == {'close'}
            if filling and filling['active'] and action != 'open_folder' and not closing_preview:
                return self.respond(409, {'error': '正在分析声音，本文件夹暂时只读。'})

            if action == 'review-help':
                import review_help
                try:
                    result = review_help.handle(payload)
                    return self.respond(200, result)
                except (OSError, RuntimeError, ValueError, TypeError, KeyError) as error:
                    reason = 'busy' if isinstance(error, BlockingIOError) else str(error)
                    allowed = reason == 'unfinished' or reason in review_help.fresh_review.REASONS
                    return self.respond(409, dict(error=reason if allowed else 'changed'))

            if action != 'open_folder' and journal.event_run(HERE):
                return self.respond(409, {'error': 'AI 筛选尚未完成核验，当前仅可预览。'})

            if action in ('audio-setting', 'audio-fill'):
                try:
                    if video_jobs.status()['active']:
                        raise ValueError('请等待当前任务结束后再试。')
                    if action == 'audio-setting' and set(payload) == {'enabled'}:
                        curation_control.set_audio(HERE, payload['enabled'])
                        return self.respond(200, payload)
                    if action == 'audio-fill' and not payload:
                        import event_movie
                        import library_export
                        if library_export.active() or event_movie.rendering():
                            raise ValueError('请等待导出或成片结束后再分析声音。')
                        return self.respond(202, video_jobs.begin_audio())
                    return self.send_error(400)
                except BlockingIOError:
                    return self.respond(409, {'error': '正在分析，请稍后再试。'})
                except ValueError as exc:
                    return self.respond(409, {'error': str(exc)})

            if action == 'library-export':
                import library_export
                payload = dict(payload, by_event=True)
                return self.respond(202, library_export.start(payload))

            if action == 'event-movie':
                import event_movie
                if set(payload) == {'close'} and re.fullmatch('[a-f0-9]{40}', str(payload['close'])):
                    event_movie.close_preview(payload['close'])
                    return self.respond(200, {'closed': True})
                if 'assist' in payload:
                    import movie_assist
                    return self.respond(200, movie_assist.handle(payload))
                keys = payload.get('tiles')
                mode = payload.get('mode', 'render')
                brief = event_movie.movie_brief.clean(payload.get('brief', ''))
                ticket = payload.get('ticket', '')
                style = payload.get('style', 'memory')
                by_event = payload.get('by_event', True)
                if (set(payload) - {'tiles', 'by_event', 'style', 'mode', 'brief', 'ticket'}
                        or mode not in ('render', 'estimate', 'request')
                        or not isinstance(ticket, str) or (ticket and not re.fullmatch('[a-f0-9]{12}', ticket))
                        or not isinstance(style, str) or style not in event_movie.STYLES
                        or type(by_event) is not bool
                        or not isinstance(keys, list) or not keys
                        or any(not isinstance(k, str) or not re.fullmatch('[a-f0-9]{64}', k) for k in keys)
                        or len(set(keys)) != len(keys)):
                    return self.respond(400, {'error': '请刷新精选素材库，勾选要用的素材后再成片。'})
                keys = tuple(sorted(keys))
                if mode != 'render':
                    return self.respond(200, event_movie.describe(keys, by_event, brief, ticket, mode == 'request'))
                return self.respond(202, event_movie.start_preview(keys, by_event=by_event,
                                                                   style=style, brief=brief, ticket=ticket))

            if action == 'feedback':
                try:
                    with LOCK:
                        feedback.mutate(payload)
                        return self.respond(200, feedback.inbox())
                except (KeyError, TypeError, OverflowError, OSError, subprocess.SubprocessError):
                    return self.respond(409, {'error': '反馈无效或素材不可用，请刷新后再试。'})
                except (RuntimeError, ValueError) as error:
                    return self.respond(409, {'error': str(error)})

            if video_action is not None:
                try:
                    if video_action == 'begin':
                        return self.respond(202, video_jobs.begin(payload))
                    if video_action == 'prepare':
                        if video_jobs.status()['active']:
                            return self.respond(202, dict(video_api().desk_state(), preparation=video_jobs.status()))
                    return self.respond(200, video_api().desk_state(video_api().update(video_action, payload)))
                except BlockingIOError:
                    if video_action in ('prepare', 'begin'):
                        progress = video_jobs.status()
                        if progress['active']:
                            return self.respond(202, progress if video_action == 'begin' else dict(video_api().desk_state(), preparation=progress))
                    return self.respond(409, {'error': '另一项操作正在保存，请稍后再试。'})
                except (RuntimeError, ValueError, OSError) as error:
                    return self.respond(409, {'error': str(error)})

            if action == 'burst_export':
                with operations.exclusive(STATE.parent):
                    data = journal.load(STATE)
                    if data['status'] not in ('awaiting_visual_review', 'adjusting'):
                        return self.respond(409, {'error': '当前状态暂不可生成连拍 GIF。'})
                    identifier = payload.get('id')
                    burst_gif.export(HERE, data, identifier)
                return self.respond(200, {'path': 'burst-gif/' + identifier})

            saving_photo = action in ('live_still', 'selection', 'selection_batch', 'hold', 'live_mode', 'live_mode_all', 'event-seen', 'event-progress', 'event-edit')
            with operations.exclusive(STATE.parent, wait=saving_photo):
                data = journal.load(STATE)
                status = data['status']
                if action != 'open_folder' and journal.event_run(HERE):
                    return self.respond(409, {'error': 'AI 筛选尚未完成核验，当前仅可预览。'})

                if action == 'open_folder':
                    target_path = payload.get('path')
                    root = Path(data['roots'][0]).resolve()
                    dest = root
                    if isinstance(target_path, str) and target_path:
                        cand = Path(target_path).resolve()
                        if cand.is_relative_to(root) and cand.is_dir():
                            dest = cand
                    open_folder(str(dest))
                    return self.respond(200, {'opened': True})

                if action == 'cleanup':
                    mode = payload.get('mode', 'trash')
                    include_tidy = bool(payload.get('include_tidy', False))
                    req_token = payload.get('token')
                    if not isinstance(req_token, str) or not req_token:
                        return self.respond(409, {'error': '清理摘要缺少校验令牌，请刷新后重试。'})
                    view = video_api().mixed_view(data)
                    result = cleanup.execute(
                        HERE, data, view,
                        mode=mode, include_tidy=include_tidy,
                        token=req_token,
                    )
                    journal.save(STATE, data)
                    return self.respond(200, result)

                if action == 'cleanup-undo':
                    result = cleanup.undo_last(HERE, data)
                    journal.save(STATE, data)
                    return self.respond(200, result)

                if action == 'event-edit':
                    import event_desk
                    return self.respond(200, event_desk.edit_events(data, payload))

                if action == 'event-clip':
                    import event_desk
                    return self.respond(200, event_desk.assign_clip(data, payload))

                if action in ('event-seen', 'event-progress'):
                    import event_desk
                    return self.respond(200, event_desk.mark(data, payload))

                if action == 'video_kind' and status in ('awaiting_visual_review', 'adjusting'):
                    item = next((entry for entry in data['items'] if entry['id'] == payload.get('id') and not entry.get('cleared')), None)
                    independent = payload.get('independent')
                    if item and independent is True and item['kind'] == 'video_unverified' and item.get('video_metadata', {}).get('has_video_stream'):
                        item.update(manual_independent_video=True, kind='video', reason='由你标为独立视频')
                    elif item and independent is False and item.get('manual_independent_video') and item['kind'] == 'video':
                        item.pop('manual_independent_video')
                        item.pop('video_choice', None)
                        item['kind'] = 'video_unverified'
                        scan.classify_unverified_videos(data['items'])
                    else:
                        return self.respond(409, {'error': '请选择类型待确认、且带有可读视频轨的文件。'})
                    if 'video_review' in data:
                        data['video_review']['revision'] += 1
                        data['video_review']['reviewed'] = False
                    journal.save(STATE, data)
                    return self.respond(200, {'saved': True})

                if action == 'strength' and status in ('awaiting_visual_review', 'adjusting') and payload.get('value') in ('light', 'smart', 'strict'):
                    data['desired_strength'] = payload['value']
                    journal.save(STATE, data)
                    return self.respond(200, {'saved': True})

                if action == 'selection' and status in ('awaiting_visual_review', 'adjusting'):
                    for item in data['items']:
                        if item['id'] == payload.get('id') and item['kind'] == 'photo' and not item.get('cleared') and isinstance(payload.get('selection'), bool):
                            set_selection(item, payload['selection'], True)
                            journal.save(STATE, data)
                            return self.respond(200, {'saved': True})

                if action == 'hold' and status in ('awaiting_visual_review', 'adjusting'):
                    for item in data['items']:
                        if item['id'] == payload.get('id') and item['kind'] == 'photo' and not item.get('cleared') and isinstance(payload.get('hold'), bool):
                            set_hold(item, payload['hold'])
                            journal.save(STATE, data)
                            return self.respond(200, {'saved': True})

                if action == 'selection_batch' and status in ('awaiting_visual_review', 'adjusting'):
                    ids = payload.get('ids')
                    selection = payload.get('selection')
                    if not isinstance(ids, list) or not ids or len(ids) > 10000 or not isinstance(selection, bool) or any(not isinstance(i, str) for i in ids):
                        return self.send_error(400)
                    photos = {x['id']: x for x in data['items'] if x.get('kind') == 'photo' and not x.get('cleared')}
                    if len(set(ids)) != len(ids) or any(i not in photos for i in ids):
                        return self.send_error(400)
                    for uid in ids:
                        set_selection(photos[uid], selection, True)
                    journal.save(STATE, data)
                    return self.respond(200, {'saved': True, 'count': len(ids)})

                if action in ('live_mode', 'live_mode_all') and status in ('awaiting_visual_review', 'adjusting') and payload.get('value') in ('complete', 'static'):
                    byid = {x.get('id'): x for x in data['items']}
                    changed = 0
                    for item in data['items']:
                        if item.get('kind') != 'photo' or item.get('cleared') or (action == 'live_mode' and item.get('id') != payload.get('id')):
                            continue
                        video = byid.get(item.get('paired_id'))
                        if video and not video.get('cleared') and video.get('kind') == 'live_attachment' and video.get('paired_id') == item.get('id'):
                            item['live_mode'] = payload['value']
                            changed += 1
                    if not changed:
                        return self.send_error(404)
                    journal.save(STATE, data)
                    return self.respond(200, {'saved': True, 'count': changed})

                if action == 'live_still' and status in ('awaiting_visual_review','adjusting'):
                    import live_covers
                    items = {i['id']:i for i in data['items']}
                    photo = items.get(payload.get('id'))
                    if not photo or 'frame' not in payload:
                        raise ValueError('请选择照片和时间点。')
                    live_covers.choose(items, photo, payload)
                    journal.save(STATE, data)
                    return self.respond(200, {'saved': True})

                if action == 'reset' and status in ('awaiting_visual_review', 'adjusting'):
                    attach_live_advice(data)
                    for item in data['items']:
                        if item['kind'] == 'photo' and not item.get('cleared'):
                            protect = item.pop('live_sound_keep', False)
                            item.pop('live_sound_advice', None)
                            set_selection(item, True if protect or item['recommendation'] is None else item['recommendation'], False)
                    journal.save(STATE, data)
                    return self.respond(200, {'saved': True})

            return self.respond(409, {'error': '当前状态不可执行此操作。'})


def recovery_server():
    """Serve the installed workbench's read-only scan notice without loading a folder runtime."""
    from html import escape
    request = json.loads(sys.stdin.readline())
    issue = scan_issue.clean(request.get('issue'))
    saved = request.get('submitted')
    payload = dict(status='blocked', read_only=True, completed=False, may_finish=False,
                   can_reset=False, can_fresh=False, analysis=dict(complete=False))
    if issue:
        payload.update(scan_issue=scan_issue.describe(issue), issue_source='launcher')
        message = scan_issue.message(issue)
    else:
        message = ('请在原对话中选 1 继续，或在新对话中确认接管并继续。无需重置。'
                   if request['zh'] else
                   'Choose option 1 in the original chat or confirm takeover and resume in a new chat. No reset is needed.')
    title = '选片台 · 只读恢复' if request['zh'] else 'Photo Curator · Read-only recovery'
    if type(saved) is int and saved > 0:
        payload['submitted_batches'] = saved
        detail = f'已保存 {saved} 批复核。' if request['zh'] else f'Saved review batches · {saved}. '
    else:
        detail = ''
    detail += ('这是打开时的状态快照。' if request['zh'] else 'This snapshot shows the state at opening.')
    assets = HERE.parent / 'assets'
    css = (assets / 'curation.html').read_text(encoding='utf-8').split('<style>', 1)[1].split('</style>', 1)[0]
    page = (f'<!doctype html><html lang="{"zh-CN" if request["zh"] else "en"}"><meta charset="utf-8">'
            '<meta name="viewport" content="width=device-width,initial-scale=1">'
            '<meta name="referrer" content="no-referrer">'
            f'<title>{title}</title><style>body{{font-family:system-ui,sans-serif}}{css}</style>'
            f'<main id="scan-blocked"><h1>{title}</h1><p role="alert">{escape(message)}</p>'
            f'<p>{detail}</p></main></html>').encode()

    class ReadOnly(http.server.BaseHTTPRequestHandler):
        # Share response headers only. No media, editing or Help handlers.
        log_message = Handler.log_message
        send_bytes = Handler.send_bytes
        respond = Handler.respond

        def do_GET(self):
            path = urlparse(self.path).path
            if path == base:
                return self.send_bytes(200, page, 'text/html; charset=utf-8')
            if path in {base + route for route in ('workbench', 'curation-progress', 'review-help', 'health')}:
                return self.respond(200, payload)
            self.send_error(404)

        def do_POST(self):
            self.send_error(405)

    base = '/' + TOKEN + '/'
    marker = Path.cwd() / 'recovery.instance'
    with http.server.ThreadingHTTPServer(('127.0.0.1', 0), ReadOnly) as server:
        server.timeout = .5
        deadline = time.monotonic() + 900
        print(f'http://127.0.0.1:{server.server_port}{base}', flush=True)
        while (time.monotonic() < deadline and not is_link(marker) and marker.is_file()
               and marker.read_text(encoding='ascii') == request['instance']):
            server.handle_request()


def start_server(open_browser=True):
    with file_lock(HERE / f'server-v{APP_PROTOCOL}.lock'):
        server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        port = server.server_address[1]
        url = f'http://127.0.0.1:{port}/{TOKEN}/'
        with staged_file(HERE / 'service.url') as temp:
            temp.write_text(url, encoding='ascii')
        if open_browser:
            webbrowser.open(url + '?tab=curate')
        try:
            server.timeout = .2
            request = HERE/'upgrade.request'
            while True:
                server.handle_request()
                if threading.active_count()==1 and not is_link(request) and request.is_file():
                    try:
                        if request.read_text()==UPGRADE_KEY:
                            break
                    except OSError:
                        pass
        finally:
            server.server_close()


def main():
    parser = argparse.ArgumentParser(description='Local unified workbench server for Photo Curator v2.')
    parser.add_argument('--no-open', action='store_true')
    parser.add_argument('--recovery', action='store_true', help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.recovery:
        return recovery_server()
    try:
        start_server(open_browser=not args.no_open)
    except BlockingIOError:
        from platform_io import service_address
        if not args.no_open:
            try:
                webbrowser.open(service_address(HERE) + '?tab=curate')
            except ValueError:
                pass


if __name__ == '__main__':
    main()
