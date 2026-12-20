"""One local job per desk. A browser may detach or reconnect without owning the work."""
import threading
import time
import uuid

import curation
import video_context as context
import video_review as vr
import video_progress as vp
from platform_io import file_lock

_guard = threading.RLock()
_job = {}


def _snapshot(label, row, started, **extra):
    now = time.time()
    out = dict(active=True, label=label, done=row.get('done', 0), total=row.get('total', 0),
               failed=row.get('failed', 0), note=row.get('note', ''),
               elapsed=max(0, int(now - started)), **extra)
    if row.get('until', 0) > now and row.get('done', 0) < row.get('total', 0):
        out['remaining'] = max(1, round(row['until'] - now))
    return out


def local_active():
    """A calendar in another tab only needs to know when to attach."""
    with _guard:
        return bool(_job.get('active') or vr.preparation_progress()['active'])


def status():
    with _guard:
        if _job.get('active'):
            phase = _job['phase']
            row = _job['rows'][phase]
            return _snapshot(row['label'], row, _job['started'], job=_job['id'], phase=phase,
                             inspecting=_job.get('inspecting'), clip=_job.get('clip'), now=time.time())
        # The CLI writes counts to an atomic snapshot. No new analysis on a GET.
        state = curation.load()
        rows = state.get('rows', {})
        if state.get('scope') != 'photos' and state.get('status') in ('preparing','review','checking'):
            for phase in ('preview', 'sound', 'videos'):
                row = rows.get(phase, {})
                if row.get('status') == 'running' or (phase == 'videos' and row.get('status') == 'waiting'):
                    label = row['label'] if row['status'] == 'running' else '等待 AI 筛选视频'
                    if phase=='sound':
                        count=state['counts'].get('videos',0)
                        if row['done']>=count:
                            continue
                        label='正在分析视频'
                        row=dict(row,total=count,until=state.get('part',{}).get('until',0))
                    if phase=='videos':
                        label='正在筛选视频'
                        row=dict(row,note='')
                    return _snapshot(label, row, state['started'], job=state['run'], phase=phase,
                                     clip=state.get('clip'), now=time.time(), inspecting=state.get('inspecting'),
                                     stale=time.time()-state['updated'] > 240)
            if state['status']=='preparing' and (not state.get('counts') or rows.get('preview',{}).get('status')=='waiting'):
                return _snapshot('正在准备视频', dict(total=state.get('counts',{}).get('videos',0)),
                                 state['started'],job=state['run'],phase='scan')
        current = vr.preparation_progress()
        if current['active']:
            return dict(current, label='视频预览', phase='preview')
        if state.get('status') in ('blocked','paused') and state.get('scope')!='photos' and any(
                rows.get(k,{}).get('status')=='error' for k in ('preview','sound','videos')):
            return dict(active=False, error='本轮有素材未能处理，已完成的结果已保留。')
        if _job:
            row = _job['rows'][_job['phase']]
            return dict(active=False, phase=_job['phase'], done=row['done'], total=row['total'], failed=row['failed'],
                        error=_job.get('error',''), notice=_job.get('notice',''))
        return current


def _report(done, total, failed=0, phase='preview'):
    with _guard:
        _job['phase'] = phase
        curation.step(_job, phase, done, total, 'running', failed=failed)
        if phase == 'sound':
            _job['rows'][phase]['label'] = '正在转写视频对白'


def _worker(audio, display_only=False):
    error = notice = ''
    try:
        def detail(sample):
            with _guard:
                _job.update(inspecting=sample['id'], clip=sample)
        with file_lock(context._safe(vr.HERE/'curation.lock')), vp.observe(detail):
            if display_only:
                view = vr.read()
                if view.get('status') != 'review' or view.get('archive_active'):
                    raise RuntimeError('工作台已改变')
                def inspecting(key):
                    with _guard:
                        _job['inspecting'] = key
                vr.prepare_display(view['items'], lambda n,t:_report(n,t,phase='display'), inspecting=inspecting)
                return
            view = vr.prepare_mixed(progress=_report)
            if audio and view.get('status')=='review' and not view.get('archive_active') and context._speech_ready():
                targets = []
                for item in view['items']:
                    if (not item.get('analysis',{}).get('has_audio') or not item.get('segment_plan')
                            or item.get('preview_unavailable')):
                        continue
                    old = context._current(item) or {}
                    speech = old.get('speech', {})
                    if (old.get('audio') is not False and speech.get('engine') not in ('SRT','VTT')
                            and (not old or speech.get('status') in ('unavailable','failed','not_run'))):
                        targets.append((item,old))
                failed = 0
                if targets:
                    _report(0,len(targets),phase='sound')
                for n,(item,old) in enumerate(targets,1):
                    vp.begin(item['id'], n, item['analysis'])
                    vp.step('context')
                    try:
                        result = context.prepare(dict(id=item['id'],revision=view['revision'],
                            mode=old.get('requested','auto'),language=old.get('language','auto'),audio=True),reuse=True)
                        failed += int(result['speech']['status'] in ('failed','unavailable'))
                    except (OSError, ValueError, RuntimeError):
                        failed += 1
                    _report(n,len(targets),failed,'sound')
                if failed:
                    notice = f'{failed} 条对白未能转写。可在「批量与设置」中重试，视频预览已保留。'
    except BlockingIOError:
        # A separate launcher won the lock. Follow its snapshot instead of restarting.
        if display_only:
            error = '另一个本机任务正在进行，稍后可继续更新视频预览。'
        else:
            notice = '正在同步本机任务进度。'
    except Exception:
        error = '视频准备未完成，请检查原片和可用空间后重试。已生成的预览会保留。'
    finally:
        with _guard:
            _job.update(active=False,error=error,notice=notice)


def begin(payload):
    display_only = payload.get('display_only',False)
    if (set(payload)-{'revision','audio','display_only'} or type(payload.get('revision')) is not int or
            type(display_only) is not bool or (display_only and payload.get('audio')) or
            type(payload.get('audio',False)) is not bool):
        raise ValueError('请核对视频准备选项。')
    with _guard:
        snapshot = status()
        if snapshot['active']:
            return snapshot
        view = vr.read()
        if not view.get('mixed') or view['status'] not in ('unprepared','review'):
            raise ValueError('目前没有可准备的独立视频。')
        if view['revision'] != payload['revision']:
            return dict(active=False, changed=True)
        if display_only and (view['status'] != 'review' or view.get('archive_active')):
            raise ValueError('当前没有可更新的旧视频预览。')
        _job.clear()
        _job.update(id=uuid.uuid4().hex, active=True, rows={}, started=time.time())
        _report(0,0,phase='display' if display_only else 'preview')
        try:
            threading.Thread(target=_worker, args=(payload.get('audio',False),display_only), daemon=True).start()
        except Exception:
            _job.clear()
            raise
        return status()
