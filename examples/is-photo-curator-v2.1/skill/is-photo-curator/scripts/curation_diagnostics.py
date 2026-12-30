"""Local, bounded operation trace. Rebuild every export from a closed vocabulary."""
import io
import json
import os
import platform
import re
import subprocess
import time
import zipfile

import scan_issue

from curation_control import checkpoint_info, gap_seconds, ACTIONS, REPAIRS, snapshot, verified
from platform_io import STATE_FILENAME, file_lock, is_link, staged_file, workspace_root

STATES = ('preparing','review','checking','ready','blocked','paused')
DESKS = ('unified', 'events')
ROWS = ('scan','poster','preview','sound','photos','videos','events')
STAGES = set(('check probe scene frames skim play verify reuse display visual moments compare '
              'context speech ambient checked failed photo_preview review inspect confirm sound takes general '
              'video selection overview evidence').split())
COMMANDS = set(('working open start curate auto_step poll curation-status curation-next curation-wait curation-step curation-begin curation-submit open-curated apply-review '
                'finish cleanup video-review video-context video-grids event-plan grids review-checks group-check scene-check').split())
BROWSER = set('opened disconnected restored script_error promise_error copied download'.split())
FIELDS = {'status': STATES, 'desk': DESKS, 'phase': (*ROWS,'prepare','review','waiting','unconfirmed',*STATES,'unknown'),
          'action': STAGES, 'command': COMMANDS, 'requirement': tuple(ACTIONS), 'poll': ('following','timed_out'),
          'outcome': ('started','ok','error','pending','waiting','version_mismatch')}
METRICS = ('elapsed_ms','duration_ms','clip','done','total','pending','failed','batch','claimed','submitted','started_ms')
HOST = ('input_tokens','context_tokens','context_limit','cached_tokens','compactions','inference_ms','transport_ms','render_ms','decision_ms')
SOURCE = ('source_ms','width','height','size_bytes','sampled_frames','sheets','evidence_bytes','evidence_frames')
METRICS += HOST + SOURCE + ('round','exit_code','errno')
FIELDS.update(scan_origin=('launcher', 'worker', 'open'),
              scan_code=(scan_issue.DENIED, scan_issue.INCOMPLETE, scan_issue.EMPTY, scan_issue.CHANGED),
              operation=scan_issue.OPERATIONS, scope=scan_issue.SCOPES)
FIELDS.update(codec=('h264','hevc','vp9','av1','mpeg4','prores','mjpeg'),
              effort=('minimal','low','medium','high','xhigh'),
              model=('gpt-5','gpt-5.1','gpt-5.2','gpt-5.3-codex','gpt-5.4','gemini-3-pro','gemini-3-flash'))
LIMIT = 512 * 1024


def number(value):
    return type(value) is int and 0 <= value <= 10**10


def safe_event(row):
    if not isinstance(row, dict):
        return {}
    fields = {k:row[k] for k, choices in FIELDS.items()
              if isinstance(row.get(k),str) and row[k] in choices}
    fields.update({k:row[k] for k in METRICS if number(row.get(k))})
    return fields


def elapsed(state):
    return max(0, int((time.time()-state.get('started',time.time()))*1000))


def append(runtime, state, **fields):
    run = state.get('run')
    if not isinstance(run,str) or not re.fullmatch('[a-zA-Z0-9]{1,64}',run):
        return
    fields['round'] = state.get('timing_round', 1)
    row = safe_event(dict(fields,status=state.get('status'),desk=state.get('desk'),
                          elapsed_ms=elapsed(state)))
    line = json.dumps(dict(row, run=run), separators=(',',':')).encode()+b'\n'
    path = runtime / 'curation-trace.jsonl'
    if is_link(path) or (path.exists() and (not path.is_file() or path.stat().st_nlink != 1)):
        return
    if path.exists() and path.stat().st_size >= LIMIT:
        with staged_file(path) as temp:
            temp.write_bytes(line)
    else:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_APPEND | getattr(os,'O_NOFOLLOW',0), 0o600)
        try:
            os.write(fd,line)
        finally:
            os.close(fd)


def transition(runtime, state, key, now):
    """Skip progress ticks and identical status polls. Timestamps describe reports only."""
    clip = state.get('clip') or {}
    phase, _, action = key.partition('/')
    row = state['rows'].get(phase,{})
    pending = sum(clean_counts(state.get('remaining'), (*ACTIONS,*REPAIRS)).values())
    marker = [key,state.get('photo_checks'),clip.get('number'),pending, row.get('failed'),state.get('working',[]),state.get('claimed'),state.get('submitted'), state.get('begun'), (state.get('photo') or {}).get('focus')]
    if marker == state.get('last_operation'):
        return
    state['last_operation'] = marker
    state['operation_at'] = now
    append(runtime,state,phase=phase,action=action or 'general',clip=None if clip.get('example') else clip.get('number'),
           done=row.get('done'),total=row.get('total'),failed=row.get('failed'),
           pending=pending,batch=len(state.get('working',[])),
           claimed=state.get('claimed'),submitted=state.get('submitted'),
           requirement=(state.get('claim') or {}).get('requirement'))


def command(runtime, name, start, result, mismatch=False, expected=None, *, poll=None):
    try:
        if name not in COMMANDS:
            return
        state = snapshot(runtime)
        if expected and state.get('run') != expected:
            return
        if result is None:
            host = {}
            if name == 'curation-submit':
                try:
                    raw = json.loads(os.getenv('PC_HOST_METRICS','')[:2048])
                    if isinstance(raw, dict) and 'scope' not in raw:
                        # Legacy host samples are diagnostics only. Request-scoped records
                        # come exclusively from the validated, deduplicated receipt below.
                        host = {k:raw.get(k) for k in (*HOST,'model','effort')}
                except (ValueError, RecursionError):
                    pass
            append(runtime,state,command=name,outcome='started',**host)
            return
        duration=int((time.monotonic()-start)*1000)
        if poll or (result == 2 and name in ('curation-step','curation-wait') and state.get('status') == 'preparing'):
            outcome = 'waiting'
        elif result == 2 and name in ('curation-step','auto_step','open-curated'):
            outcome = 'pending'
        else:
            outcome = 'version_mismatch' if mismatch else 'ok' if result == 0 else 'error'
        append(runtime,state,command=name,outcome=outcome,exit_code=result,poll=poll,
               started_ms=max(0,elapsed(state)-duration),duration_ms=duration,pending=sum(clean_counts(state.get('remaining'), (*ACTIONS,*REPAIRS)).values()))
    except Exception:
        pass  # Optional telemetry must never change the launcher result.


def history(runtime, state):
    path = runtime / 'curation-trace.jsonl'
    if is_link(path) or not path.is_file() or path.stat().st_size > LIMIT+2048:
        return []
    rows = []
    with path.open('rb') as f:
        for line in f.read(LIMIT+2048).splitlines():
            try:
                row = json.loads(line)
                if isinstance(row,dict) and row.get('run') == state.get('run'):
                    rows.append(safe_event(row))
            except (ValueError, RecursionError):
                continue
    return rows[-2000:]


def clean_counts(data, names):
    return {k:data[k] for k in names if isinstance(data,dict) and number(data.get(k))}


def ffmpeg_version(runtime):
    # Do not execute a binary from a media directory when exporting a report.
    for path in os.get_exec_path():
        if not os.path.isabs(path) or os.path.realpath(path) in (
                str(runtime), str(runtime.parent), str(workspace_root(runtime)), os.path.realpath(os.getcwd())):
            continue
        program = os.path.join(path,'ffmpeg.exe' if os.name=='nt' else 'ffmpeg')
        if os.path.isfile(program):
            try:
                result = subprocess.run([program,'-version'],stdin=subprocess.DEVNULL,
                                        stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=2)
                match = re.match(rb'ffmpeg version n?([0-9.]{1,20})',result.stdout)
                if match:
                    return match[1].decode()
            except (OSError,subprocess.SubprocessError):
                break
    return 'unknown'


def video_performance(events, state):
    """Attribute commands only inside observed single-video review windows."""
    rows = {}
    def item(key):
        return rows.setdefault(key, dict(subject=key, review_ms=0, local_ms=0,
            retry_wait_ms=0, attempts=0, errors=[], commands=[], preview_ms=0, audio_ms=0,
            **dict.fromkeys((*HOST,*SOURCE,'codec','model','effort'), 'unknown')))

    active = retry = attempt = None
    for e in events:
        now = e.get('elapsed_ms')
        if now is None:
            continue
        if 'phase' in e:
            key = 'video:' + str(e['clip']) if e.get('clip') else None
            if key and e.get('round',1)>1:
                key += ':' + str(e['round'])
            if e.get('action') == 'evidence':
                if key:
                    item(key)['evidence_ready_ms'] = now
                    item(key).update({k:e[k] for k in (*SOURCE,'codec') if k in e})
                continue
            target = key if e['phase']=='videos' else None
            if active and active != target:
                r = item(active)
                r['review_ms'] += max(0,now-start)
                if attempt is not None:
                    r['local_ms'] += max(0,now-max(covered,attempt))
                    r['commands'].append(dict(command='curation-submit',started_ms=attempt,
                        duration_ms=max(0,now-attempt),outcome='window_end'))
            if target != active:
                active, start, retry, attempt = target, now, None, None
                covered = now
            continue
        if not active or 'command' not in e:
            continue
        r = item(active)
        submit = e['command']=='curation-submit'
        if e.get('outcome')=='started':
            if submit:
                r['attempts'] += 1
                if 'evidence_ready_ms' in r:
                    r.setdefault('evidence_to_submit_ms',max(0,now-r['evidence_ready_ms']))
                if retry is not None:
                    r['retry_wait_ms'] += max(0,now-retry)
                    retry = None
                attempt = now
                r.update({k:e[k] for k in (*HOST,'model','effort') if k in e})
            continue
        begin = e.get('started_ms',now)
        if begin < start:
            continue  # Previous submission also prepared this claim.
        r['commands'].append({k:e[k] for k in ('command','started_ms','duration_ms','outcome','exit_code') if k in e})
        if e.get('outcome') in ('error','version_mismatch'):
            r['errors'].append(e['command']+'_'+e['outcome'])
            if submit:
                retry = now
        if submit:
            attempt = None
        if retry is None or retry == now:
            r['local_ms'] += max(0,now-max(begin,covered))
        covered = max(covered,now)

    for interval in (state.get('timing') or {}).get('intervals',[]):
        if not isinstance(interval,list) or len(interval)!=3:
            continue
        key,stage,seconds = interval
        if not re.fullmatch(r'video:[0-9]{1,8}(?::[0-9]{1,8})?',str(key)):
            continue
        if type(seconds) not in (int,float) or not 0<=seconds<10**8:
            continue
        field = {'preview':'preview_ms','sound':'audio_ms'}.get(str(stage).split('/')[0])
        if field:
            item(key)[field] += round(seconds*1000)
    cumulative = 0
    for key,r in rows.items():
        if number(r['evidence_bytes']):
            cumulative += r['evidence_bytes']
        r['observed_evidence_bytes_total'] = cumulative
        r.setdefault('evidence_to_submit_ms',None)
        r['complete'] = key != active and r['review_ms']>0
        r['unexplained_ms'] = max(0,r['review_ms']-r['local_ms']-r['retry_wait_ms']) if r['complete'] else None
    return rows


def performance_report(rows):
    import statistics
    times = [r['review_ms'] for r in rows.values() if r['complete']]
    median = statistics.median(times) if times else None
    findings = []
    for key,r in rows.items():
        flags = []
        if r['retry_wait_ms']:
            flags.append('RETRY_WAIT')
        if len(r['errors'])>=2:
            flags.append('REPEATED_ERRORS')
        if r['complete'] and len(times)>=3 and r['review_ms']>=1.5*median:
            flags.append('SLOW_VIDEO')
        if (r['unexplained_ms'] or 0)>=30000:
            flags.append('UNEXPLAINED_GAP')
        if number(r['context_tokens']) and number(r['context_limit']) and r['context_limit'] and r['context_tokens']>=.8*r['context_limit']:
            flags.append('HIGH_CONTEXT_USAGE')
        if number(r['compactions']) and r['compactions']:
            flags.append('COMPACTION_REPORTED')
        if flags:
            findings.append(dict(subject=key,flags=flags))
    return dict(median_review_ms=median, findings=findings,
        retry_wait_ms=sum(r['retry_wait_ms'] for r in rows.values()),
        context_samples=sum(number(r['context_tokens']) for r in rows.values()),
        repeated_errors=sorted({err for r in rows.values() for err in r['errors']
            if sum(x['errors'].count(err) for x in rows.values())>=2}))


def video_history(runtime,state):
    try:
        rows = video_performance(history(runtime,state),state)
        return {k:{f:r[f] for f in ('attempts','local_ms','retry_wait_ms','unexplained_ms','review_ms')}
                for k,r in rows.items() if r['complete']}
    except (OSError,ValueError,TypeError,AttributeError):
        return {}


AUDIO_STATES = ('ready', 'no_audio', 'silent', 'no_speech', 'unavailable', 'failed', 'skipped', 'imported')
AUDIO_FIELDS = ('attempts', 'elapsed_ms', 'speech_cues', 'ambient_cues', 'errors') + tuple(
    f'{channel}_{status}' for channel in ('speech', 'ambient') for status in AUDIO_STATES)


def audio_counts(runtime):
    path = runtime / 'audio-counts.json'
    try:
        if not is_link(path) and path.is_file() and path.stat().st_size < 16384:
            raw = json.loads(path.read_text(encoding='utf-8'))
            if isinstance(raw, dict):
                return {kind: clean_counts(raw.get(kind), AUDIO_FIELDS) for kind in ('video', 'live')}
    except (ValueError, OSError):
        pass
    return {'video': {}, 'live': {}}


def record_audio(runtime, kind, started, entry):
    # Called under video-context.lock. Never serialize a cue, path, ID or exception.
    try:
        totals = audio_counts(runtime)
        counts = totals[kind]
        def add(field, value=1):
            counts[field] = counts.get(field, 0) + value
        add('attempts')
        add('elapsed_ms', round((time.monotonic() - started) * 1000))
        if entry is None:
            add('errors')
        else:
            for channel in ('speech', 'ambient'):
                evidence = entry[channel]
                status = 'imported' if evidence.get('engine') in ('SRT', 'VTT') else evidence['status']
                if status in AUDIO_STATES:
                    add(channel + '_' + status)
                add(channel + '_cues', sum(c['kind'] == channel for c in entry['cues']))
        with staged_file(runtime / 'audio-counts.json') as temp:
            temp.write_text(json.dumps(totals), encoding='utf-8')
    except Exception:
        pass  # Optional statistics cannot block analysis.


def audio_report(runtime):
    from video_context import capabilities
    from curation_control import audio_enabled
    return dict(capabilities=capabilities(), folder_enabled=audio_enabled(runtime), workspace_attempts=audio_counts(runtime),
                scope='Cumulative since instrumentation. Includes retries and imports, excludes cache hits.')


def recover_wait(state, events):
    """Move only a trace-proven, closed legacy pre-claim interval, once."""
    timing = state.get('timing') or {}
    totals = timing.get('totals',{})
    if state.get('wait_corrected') or not totals.get('photos/general'):
        return
    phases = [r for r in events if 'phase' in r]
    for row,following in zip(phases,phases[1:]):
        if row.get('claimed') or row.get('submitted'):
            return
        if (row.get('phase')=='photos' and row.get('action')=='general' and row.get('done')==0
                and row.get('batch')==0 and following.get('phase')=='waiting'
                and row.get('round')==following.get('round') and row.get('pending')==following.get('pending')
                and number(row.get('elapsed_ms')) and number(following.get('elapsed_ms'))):
            delta = (following['elapsed_ms']-row['elapsed_ms'])/1000
            if 0<delta<=totals['photos/general']+.01:
                delta = min(delta,totals['photos/general'])
                totals['photos/general'] -= delta
                totals['waiting'] = totals.get('waiting',0)+delta
                state['wait_corrected'] = True
            return


def bundle(runtime, client=None, mismatch=False, *, probe_tools=False, build=None):
    client = client or {}
    state = snapshot(runtime)
    scan_error = scan_issue.current(runtime, state)
    previous = scan_issue.clean(state.get('last_scan_issue'))
    if scan_error:
        state = dict(state, status='blocked', remaining={})
    events = history(runtime,state)
    recover_wait(state,events)
    agent = [r for r in events if 'command' in r]
    ended = [r for r in agent if r.get('outcome')!='started']
    media = [r for r in events if 'clip' in r]
    errors = [r for r in events if r.get('outcome') in ('error','version_mismatch')
              or r.get('failed') or r.get('action')=='failed']
    browser = [{'event':r['event'],'age_s':r['age_s']} for r in client.get('events',[])[-64:]
               if isinstance(r,dict) and isinstance(r.get('event'),str)
               and r['event'] in BROWSER and number(r.get('age_s'))]
    summary = {k:state[k] for k in ('desk','status') if state.get(k) in FIELDS[k]}
    if not scan_error:
        summary['counts'] = clean_counts(state.get('counts'),('photos','videos','screen','screenshots','live','uncertain'))
    summary['verified'] = verified(state)
    summary['recheck_after_completion'] = state.get('scan_after_ready') is True
    pending = clean_counts(state.get('remaining'),(*ACTIONS,*REPAIRS))
    summary['requirements_recorded'] = isinstance(state.get('remaining'),dict)
    timing = state.get('timing') or {}
    totals = {}
    for key, seconds in timing.get('totals',{}).items():
        phase, _, action = key.partition('/')
        if (phase in FIELDS['phase'] and (not action or action in STAGES)
                and type(seconds) in (int,float) and 0 <= seconds < 10**8):
            totals[key] = round(seconds,3)
    now = time.time()
    key = timing.get('active')
    if isinstance(key,str) and key!='ready' and isinstance(timing.get('since'), (int,float)):
        phase, _, action = key.partition('/')
        if phase in FIELDS['phase'] and (not action or action in STAGES):
            gap = gap_seconds(state,now)
            totals[key] = round(totals.get(key,0)+max(0,now-timing['since']-gap),3)
            if gap:
                totals['unconfirmed'] = round(totals.get('unconfirmed',0)+gap,3)
    # Command starts show a client request. Worker completions and automatic steps do not.
    requests = [e for e in agent if e.get('outcome') == 'started' and e['command'] not in ('poll','auto_step')]
    polls = [e for e in agent if 'poll' in e]
    summary.update(poll_timeouts=len(polls), auto_continuations=sum(e['poll']=='following' for e in polls),
                   last_poll=polls[-1]['poll'] if polls else None,
                   last_request=requests[-1]['command'] if requests else None,
                   last_request_age_s=max(0,(elapsed(state)-requests[-1]['elapsed_ms'])//1000)
                   if requests and 'elapsed_ms' in requests[-1] else None,
                   continuation_copies=sum(e['event']=='copied' for e in browser))
    info = checkpoint_info(state,now)
    summary.update(auto_steps=sum(r.get('command')=='auto_step' and r.get('outcome')=='started' for r in events),
                   contact_age_s=info['contact_age_s'], owner_known=bool(state.get('review_owner')),
                   owner_epoch=info['owner_epoch'], takeovers=state.get('takeovers') if number(state.get('takeovers')) else 0,
                   last_commit_age_s=max(0,int(now-state['submitted_at'])) if state.get('submitted_at') else None,
                   overlap_s=round((state.get('media_overlap') or {}).get('seconds',0),3),
                   host_ms={k:sum(r[k] for r in agent if k in r) if any(k in r for r in agent) else None
                            for k in HOST if k.endswith('_ms')})
    for field in ('preview_s','sound_s'):
        value = (state.get('media_overlap') or {}).get(field)
        summary['parallel_'+field] = round(value,3) if type(value) in (int,float) and 0<=value<10**8 else None
    if state.get('pipeline'):
        summary['media_pending'] = True
    codes = []
    recovered = []
    scan_details = {}
    if scan_error:
        codes.append(scan_error['code'])
        scan_details['scan_issue'] = scan_issue.describe(scan_error)
    if previous:
        scan_details['last_scan_issue'] = scan_issue.describe(previous)
        if not scan_error and state.get('rows', {}).get('scan', {}).get('status') == 'ready':
            recovered.append(previous['code'])
    import review_usage
    usage = review_usage.empty()
    clip_usage = {}
    inventory = runtime / STATE_FILENAME
    if inventory.is_file() and not is_link(inventory):
        try:
            data = json.loads(inventory.read_text(encoding='utf-8'))
            if isinstance(data.get('items'), list):
                usage = review_usage.summary(state, data, clips=clip_usage, runtime=runtime)
            if data.get('current_round') and data.get('status') not in ('organized','adjusting'):
                codes.append('RECOVERY_REQUIRED')
            elif not scan_error and state.get('status') in ('review','blocked') and isinstance(data.get('items'),list):
                import workflow
                photos = [i for i in data['items'] if i.get('kind') == 'photo']
                if photos:
                    missing = sum(workflow.scan.needs_preview(i, runtime/'previews') for i in photos)
                    summary['missing_photo_previews'] = missing
                    issue = workflow.grid_issue(data, runtime)
                    summary['grid_issue'] = issue
                    if pending.get('photos') or pending.get('finish') or not summary['requirements_recorded']:
                        if missing:
                            codes.append('PHOTO_PREVIEW_INCOMPLETE')
                        if issue or any(not i.get('preview') and not i.get('analysis_unavailable') for i in photos):
                            codes.append('PHOTO_GRID_INCOMPLETE')
        except (ValueError, AttributeError, TypeError, OSError):
            codes.append('INVENTORY_UNREADABLE')
    status = state.get('status')
    if not state:
        codes.append('NO_PROGRESS_RECEIPT')
    age = max(0,int(time.time()-state.get('operation_at',state.get('updated',time.time()))))
    summary['last_operation_age_s'] = age
    lock = runtime/'curation.lock'
    worker = 'unknown'
    try:
        if not is_link(lock) and lock.is_file():
            with file_lock(lock):
                worker = 'free'
        elif not lock.exists() and not is_link(lock):
            worker = 'absent'
    except BlockingIOError:
        worker = 'held'
    except OSError:
        pass
    active = state.get('working') or []
    claimed = state.get('claim') or {}
    key = claimed.get('requirement') if isinstance(claimed,dict) else None
    summary.update(worker_lock=worker, working_count=len(active) if isinstance(active,list) else 0,
                   claimed=state.get('claimed') if number(state.get('claimed')) else 0,
                   submitted=state.get('submitted') if number(state.get('submitted')) else 0,
                   active_requirement=key if isinstance(key,str) and key in ACTIONS else None)
    summary['last_claimed_requirement'] = next((r['requirement'] for r in reversed(events) if 'requirement' in r),None)
    summary['first_batch_claimed'] = bool(summary['claimed'])
    if status=='review':
        codes.append('AGENT_REVIEW_PENDING')
        if not active and not summary['active_requirement']:
            codes.append('REVIEW_NOT_CLAIMED')
            if polls and polls[-1]['poll']=='timed_out' and not any(
                    r.get('elapsed_ms',0)>polls[-1].get('elapsed_ms',0) for r in requests):
                codes.append('NO_FOLLOWUP_AFTER_TIMEOUT')
        elif summary['active_requirement']:
            codes.append('REVIEW_SUBMISSION_PENDING')
            if age >= 120 and not summary['submitted'] and any(e['command']=='auto_step' for e in agent):
                codes.append('FIRST_SUBMISSION_DELAYED')
    if status=='preparing' and worker in ('free','absent'):
        codes.append('PREPARATION_INTERRUPTED')
    if summary['active_requirement'] and key=='video':
        starts = [r for r in events if r.get('claimed')==summary['claimed'] and 'phase' in r]
        if starts:
            since = starts[0].get('elapsed_ms',0)
            summary['attempts_since_claim'] = sum(r.get('elapsed_ms',0)>=since and
                r['command']=='curation-submit' for r in requests)
    if status=='review' and summary['submitted'] and key and (info['contact_age_s'] or 0)>=300:
        codes.append('MID_REVIEW_STALE')
    if status in ('review','checking') and (info['contact_age_s'] or 0)>=300:
        codes.append('AGENT_ACTIVITY_STALE')
    if status=='preparing' and worker=='held' and time.time()-state.get('updated',time.time()) >= 240:
        codes.append('PREPARATION_STALLED')
    if pending.get('preview') or any(r.get('action')=='failed' for r in media):
        codes.append('PREVIEW_FAILED')
    if any(r['event']=='disconnected' for r in browser):
        codes.append('SERVICE_DISCONNECTED')
    if status=='checking' or (not summary['verified'] and ended and ended[-1].get('outcome')=='pending'):
        codes.append('VERIFICATION_INCOMPLETE')
    if status=='blocked':
        codes.append('WORKFLOW_BLOCKED')
    last_mismatch = max((n for n,r in enumerate(agent) if r.get('outcome')=='version_mismatch'), default=-1)
    if mismatch:
        codes.append('VERSION_MISMATCH')
    elif last_mismatch>=0:
        if any(r.get('outcome')=='ok' and r['command'] in ('curate','curation-step','curation-submit','auto_step')
               for r in agent[last_mismatch+1:]):
            recovered.append('VERSION_MISMATCH')
        else:
            codes.append('VERSION_RECHECK_NEEDED')
    if status=='review' and len(ended)>=3 and all(
            r.get('command')=='curation-status' and r.get('pending')==sum(pending.values())
            for r in ended[-3:]):
        codes.append('REPEATED_NO_PROGRESS')
    revision = state.get('skill_revision')
    # The deployment fingerprint also identifies unpacked installations with no Git receipt.
    stamp = runtime/'package.revision'
    try:
        stamp_value = stamp.read_text().strip() if not is_link(stamp) and stamp.is_file() and stamp.stat().st_size <= 128 else ''
    except (OSError, UnicodeError):
        stamp_value = ''
    browser_name = client.get('browser')
    env = dict(os=platform.system(),os_release=platform.release(),python=platform.python_version(),
               runtime_sha256=stamp_value if re.fullmatch('[a-f0-9]{64}',stamp_value) else 'unknown',
               skill=revision if isinstance(revision,str) and re.fullmatch('[a-f0-9]{40}',revision) else 'unknown',
               browser=browser_name if isinstance(browser_name,str) and re.fullmatch(
                   r'(Chrome|Safari|Firefox|Edge)/[0-9]{1,4}',browser_name) else 'unknown',
               ffmpeg=ffmpeg_version(runtime) if probe_tools else 'unknown')
    advice = ('Rejoin the same review and check pending evidence. Preserve saved choices.' if status=='review'
              else 'Check the latest workspace status before resuming. Never reset an active review.')
    if 'REVIEW_NOT_CLAIMED' in codes:
        advice = 'If the original conversation ended, resume the same review and use curation-step --run <RUN> --begin --follow. Do not reset.'
    if 'FIRST_SUBMISSION_DELAYED' in codes:
        advice = ('The first batch was issued but no submission is recorded. Check the conversation first. '
                  'If it ended, rejoin the outstanding batch with curation-step --run <RUN> --begin --follow.')
    if 'PHOTO_PREVIEW_INCOMPLETE' in codes or 'PHOTO_GRID_INCOMPLETE' in codes:
        advice = ('Resume with curate using the same menu and scope to repair previews and grids. '
                  'Check persistent decode errors before claiming another batch. Do not reset.')
    if 'MID_REVIEW_STALE' in codes:
        advice = ('Check the original conversation. If ended, confirm the last saved batch and rejoin '
                  'with curation-step --run <RUN> --begin --follow. Never reset or resubmit blindly.')
    if mismatch:
        advice = 'Check installed and deployed builds. Reopen with option 1 when idle. Preserve the current run.'
    if scan_error:
        advice = scan_issue.message(scan_error)
    if worker=='held':
        advice = 'A local worker lock was held at export. Follow the existing job before taking another action.'
    if build:
        env['expected_sha256'] = build['expected']
        env['actual_sha256'] = build['actual']
        env['mismatch_reasons'] = build['reasons']
    blockers = [code for code in codes if code in (*FIELDS['scan_code'],'WORKFLOW_BLOCKED','VERSION_MISMATCH','RECOVERY_REQUIRED',
                'PHOTO_GRID_INCOMPLETE','PHOTO_PREVIEW_INCOMPLETE','PREPARATION_INTERRUPTED','INVENTORY_UNREADABLE')]
    readme = ('# Photo Curator diagnostics\n\nLast recorded state: '+summary.get('status','unknown')+
              '\n\nFindings: '+(', '.join(codes) or 'No rule matched')+'\n\n'+advice+
              '\n\nTimes are relative to launch. Browser ages are seconds before export. '
              'The trace is bounded and may be incomplete. Commands show local operations only. '
              'Silence cannot prove that a model stopped. Browser events require a browser export.\n')
    readme += ('Last request measures launcher contact, excluding automatic steps and worker completions. '
               'Poll timeouts are waiting windows. Following means the same process continued. '
               'A copied prompt cannot prove it was sent. Waiting measures time before a claim. '
               'runtime_sha256 fingerprints the deployed scripts and assets when no Git receipt exists.\n')
    videos = video_performance(events,state)
    # Join only verified receipt ordinals. Timed traces can rotate or end mid-clip.
    if usage.get('efficiency'):
        for subject, row in videos.items():
            if subject in clip_usage:
                row['usage'] = clip_usage[subject]
                counts = row['usage'].get('measured') or {}
                for metric in ('input', 'cached', 'output', 'reasoning'):
                    row[metric + '_tokens'] = counts[metric] if counts.get(metric) is not None else 'unknown'
    usage_report = {k:usage[k] for k in ('status', 'simulated', 'collecting', 'efficiency') if k in usage}
    readme += ('\nreview-usage.json covers this run only. Measured response counts include cache within input '
               'and reasoning within output. The cache share uses only matched pairs. Estimated values are '
               'visible payload equivalents. Never add them to measured counts. Null means unknown. '
               'Video usage is a subset of the same receipt. Retries are already included.\n')
    performance = performance_report(videos)
    readme += ("\nvideo-performance.jsonl uses milliseconds. Only complete review windows support attribution. "
               "Retry wait includes intervening work. Unexplained time is not inference time. "
               "Zero preparation time means no observed interval. Evidence bytes measure JSON, not tokens or image data. "
               "Compare slow clips (>=1.5x median, minimum 3) with similar sources. Check repeated errors before retrying. "
               "For gaps >=30s compare host latency and compactions. Context >=80% is a signal, not proof of slowdown.\n")
    stream = io.BytesIO()
    with zipfile.ZipFile(stream,'w',zipfile.ZIP_DEFLATED) as archive:
        archive.writestr('README.md',readme)
        for name,data in [('diagnosis',dict(schema=2,video_performance=performance,codes=codes,advice=advice,**scan_details,
                              blockers=blockers, recovered=recovered, observations=[c for c in codes if c not in blockers])),('environment',env),
                          ('audio-report',audio_report(runtime)),('run-summary',summary),('pending-work',pending),
                          ('review-usage',usage_report),('timing-report',totals)]:
            archive.writestr(name+'.json',json.dumps(data,indent=2))
        for name,rows in [('video-performance',videos.values()),('execution-timeline',events),('agent-operations',agent),
                          ('browser-events',browser),('media-processing',media),('errors',errors)]:
            archive.writestr(name+'.jsonl',''.join(json.dumps(row)+'\n' for row in rows))
    return stream.getvalue()
