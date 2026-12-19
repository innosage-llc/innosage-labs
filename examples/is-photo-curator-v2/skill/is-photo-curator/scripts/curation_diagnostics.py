"""Local, bounded operation trace. Rebuild every export from a closed vocabulary."""
import io
import json
import os
import platform
import re
import subprocess
import time
import zipfile

from curation_control import ACTIONS, REPAIRS, snapshot, verified
from platform_io import STATE_FILENAME, file_lock, is_link, staged_file

STATES = ('preparing','review','checking','ready','blocked','paused')
DESKS = ('unified', 'events')
ROWS = ('scan','poster','preview','sound','photos','videos','events')
STAGES = set(('check probe scene frames skim play verify reuse display visual moments compare '
              'context speech ambient checked failed review inspect confirm sound takes general '
              'video selection overview').split())
COMMANDS = set(('working curate curation-status curation-next curation-wait curation-step curation-begin curation-submit open-curated apply-review '
                'finish cleanup video-review video-context video-grids event-plan grids group-check scene-check').split())
BROWSER = set('opened disconnected restored script_error promise_error copied download'.split())
FIELDS = {'status': STATES, 'desk': DESKS, 'phase': (*ROWS,'prepare','review',*STATES,'unknown'),
          'action': STAGES, 'command': COMMANDS, 'requirement': tuple(ACTIONS), 'outcome': ('started','ok','error','pending','version_mismatch')}
METRICS = ('elapsed_ms','duration_ms','clip','done','total','pending','failed','batch','claimed','submitted','started_ms')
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
    marker = [key,clip.get('number'),pending, row.get('failed'),state.get('working',[]),state.get('claimed'),state.get('submitted'), state.get('begun'), (state.get('photo') or {}).get('focus')]
    if marker == state.get('last_operation'):
        return
    state['last_operation'] = marker
    state['operation_at'] = now
    append(runtime,state,phase=phase,action=action or 'general',clip=clip.get('number'),
           done=row.get('done'),total=row.get('total'),failed=row.get('failed'),
           pending=pending,batch=len(state.get('working',[])),
           claimed=state.get('claimed'),submitted=state.get('submitted'),
           requirement=(state.get('claim') or {}).get('requirement'))


def command(runtime, name, start, result, mismatch=False, expected=None):
    try:
        if name not in COMMANDS:
            return
        state = snapshot(runtime)
        if expected and state.get('run') != expected:
            return
        if result is None:
            append(runtime,state,command=name,outcome='started')
            return
        duration=int((time.monotonic()-start)*1000)
        outcome = 'version_mismatch' if mismatch else 'ok' if result == 0 else (
            'pending' if name in ('curation-step','open-curated') and result == 2 else 'error')
        append(runtime,state,command=name,outcome=outcome,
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
        if not os.path.isabs(path) or os.path.realpath(path) in (str(runtime), str(runtime.parent), os.path.realpath(os.getcwd())):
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


def bundle(runtime, client=None, mismatch=False, *, probe_tools=False):
    client = client or {}
    state = snapshot(runtime)
    events = history(runtime,state)
    agent = [r for r in events if 'command' in r]
    ended = [r for r in agent if r.get('outcome')!='started']
    media = [r for r in events if 'clip' in r]
    errors = [r for r in events if r.get('outcome') in ('error','version_mismatch')
              or r.get('failed') or r.get('action')=='failed']
    browser = [{'event':r['event'],'age_s':r['age_s']} for r in client.get('events',[])[-64:]
               if isinstance(r,dict) and isinstance(r.get('event'),str)
               and r['event'] in BROWSER and number(r.get('age_s'))]
    summary = {k:state[k] for k in ('desk','status') if state.get(k) in FIELDS[k]}
    summary['counts'] = clean_counts(state.get('counts'),('photos','videos','screen','screenshots','live','uncertain'))
    summary['verified'] = verified(state)
    pending = clean_counts(state.get('remaining'),(*ACTIONS,*REPAIRS))
    summary['requirements_recorded'] = isinstance(state.get('remaining'),dict)
    timing = state.get('timing') or {}
    totals = {}
    for key, seconds in timing.get('totals',{}).items():
        phase, _, action = key.partition('/')
        if (phase in FIELDS['phase'] and (not action or action in STAGES)
                and type(seconds) in (int,float) and 0 <= seconds < 10**8):
            totals[key] = round(seconds,3)
    codes = []
    inventory = runtime / STATE_FILENAME
    if inventory.is_file() and not is_link(inventory):
        try:
            data = json.loads(inventory.read_text(encoding='utf-8'))
            if data.get('current_round') and data.get('status') not in ('organized','adjusting'):
                codes.append('RECOVERY_REQUIRED')
            elif state.get('status') in ('review','blocked') and isinstance(data.get('items'),list):
                import workflow
                photos = [i for i in data['items'] if i.get('kind') == 'photo']
                if photos:
                    missing = sum(workflow.scan.needs_preview(i, runtime/'previews') for i in photos)
                    summary['missing_photo_previews'] = missing
                    if missing:
                        codes.append('PHOTO_PREVIEW_INCOMPLETE')
                    if (any(not i.get('preview') and not i.get('analysis_unavailable') for i in photos)
                            or not workflow.grid_current(data, runtime)):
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
        elif summary['active_requirement']:
            codes.append('REVIEW_SUBMISSION_PENDING')
    if status=='preparing' and worker in ('free','absent'):
        codes.append('PREPARATION_INTERRUPTED')
    if status in ('review','checking') and age >= 240:
        codes.append('AGENT_ACTIVITY_STALE')
    if status=='preparing' and time.time()-state.get('updated',time.time()) >= 240:
        codes.append('PREPARATION_STALLED')
    if pending.get('preview') or any(r.get('action')=='failed' for r in media):
        codes.append('PREVIEW_FAILED')
    if any(r['event']=='disconnected' for r in browser):
        codes.append('SERVICE_DISCONNECTED')
    if status=='checking' or (not summary['verified'] and any(r.get('outcome')=='pending' for r in agent)):
        codes.append('VERIFICATION_INCOMPLETE')
    if status=='blocked':
        codes.append('WORKFLOW_BLOCKED')
    if mismatch or any(r.get('outcome')=='version_mismatch' for r in errors):
        codes.append('VERSION_MISMATCH')
    if status=='review' and len(ended)>=3 and all(
            r.get('command')=='curation-status' and r.get('pending')==sum(pending.values())
            for r in ended[-3:]):
        codes.append('REPEATED_NO_PROGRESS')
    revision = state.get('skill_revision')
    browser_name = client.get('browser')
    env = dict(os=platform.system(),os_release=platform.release(),python=platform.python_version(),
               skill=revision if isinstance(revision,str) and re.fullmatch('[a-f0-9]{40}',revision) else 'unknown',
               browser=browser_name if isinstance(browser_name,str) and re.fullmatch(
                   r'(Chrome|Safari|Firefox|Edge)/[0-9]{1,4}',browser_name) else 'unknown',
               ffmpeg=ffmpeg_version(runtime) if probe_tools else 'unknown')
    advice = ('Rejoin the same review and check pending evidence. Preserve saved choices.' if status=='review'
              else 'Check the latest workspace status before resuming. Never reset an active review.')
    if 'REVIEW_NOT_CLAIMED' in codes:
        advice = 'If the original conversation ended, resume the same review and request curation-step. Do not reset.'
    if 'PHOTO_PREVIEW_INCOMPLETE' in codes or 'PHOTO_GRID_INCOMPLETE' in codes:
        advice = ('Resume with curate using the same menu and scope to repair previews and grids. '
                  'Check persistent decode errors before claiming another batch. Do not reset.')
    if worker=='held':
        advice = 'A local worker lock was held at export. Follow the existing job before taking another action.'
    readme = ('# Photo Curator diagnostics\n\nLast recorded state: '+summary.get('status','unknown')+
              '\n\nFindings: '+(', '.join(codes) or 'No rule matched')+'\n\n'+advice+
              '\n\nTimes are relative to launch. Browser ages are seconds before export. '
              'The trace is bounded and may be incomplete. Commands show local operations only. '
              'Silence cannot prove that a model stopped. Browser events require a browser export.\n')
    stream = io.BytesIO()
    with zipfile.ZipFile(stream,'w',zipfile.ZIP_DEFLATED) as archive:
        archive.writestr('README.md',readme)
        for name,data in [('diagnosis',dict(schema=2,codes=codes,advice=advice)),('environment',env),
                          ('run-summary',summary),('pending-work',pending),('timing-report',totals)]:
            archive.writestr(name+'.json',json.dumps(data,indent=2))
        for name,rows in [('execution-timeline',events),('agent-operations',agent),
                          ('browser-events',browser),('media-processing',media),('errors',errors)]:
            archive.writestr(name+'.jsonl',''.join(json.dumps(row)+'\n' for row in rows))
    return stream.getvalue()
