"""Local review server with journalled incremental operations and real progress."""
import copy
import argparse
import http.server
import json
import os
import re
import secrets
import subprocess
import threading
import time
import uuid
from urllib.parse import parse_qs, urlparse
from urllib.request import urlopen
import journal
import feedback
import operations
import reconcile
import scan
import live_preview
import burst_gif
from platform_io import (WINDOWS, APP_PROTOCOL, KEEP_PHOTOS, SHARED_ASSETS, STATE_FILENAME,
                         file_lock, open_folder, Path, service_address, staged_file)

HERE = Path(__file__).resolve().parent
STATE = HERE / STATE_FILENAME
ASSETS = HERE / SHARED_ASSETS
# Pin the build loaded by this process, independently of later installer writes.
REVISION_FILE = HERE / 'package.revision'
LOADED_REVISION = REVISION_FILE.read_text() if REVISION_FILE.is_file() else None
LOCK = threading.RLock()
TOKEN = secrets.token_urlsafe(32)
PROGRESS_VIEW = (None, 0)


def video_api():
    try:
        import video_review
    except (ImportError, SyntaxError) as error:
        raise RuntimeError('视频选片模块不可用，请检查安装。') from error
    return video_review


def has_videos(data):
    return 'video_review' in data or any(i['kind'] == 'video' for i in data['items'])


def attach_live_advice(data):
    if any(item['kind'] == 'live_attachment' for item in data['items']):
        try:
            import video_context
            video_context.attach_live(data)
        except (ImportError, SyntaxError):
            pass  # Optional audio advice must not interrupt photo review.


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

def write_progress(task, stage, done, total, force=False):
    now=time.monotonic()
    if force or stage != getattr(write_progress,'stage',None) or now-getattr(write_progress,'last',0) >= .25 or (total and done==total):
        journal.save(STATE.parent/'work-progress.json', {'task_id':task,'stage':stage,'done':done,'total':total})
        write_progress.last=now; write_progress.stage=stage

def update_task(task, **changes):
    with LOCK:
        data=journal.load(STATE)
        if data.get('task_id') != task: return False
        data.update(changes)
        journal.save(STATE,data)
        return True

def worker(task, action, snapshot, log):
    report=lambda stage,n,total:write_progress(task,stage,n,total)
    try:
        # The request releases its process-wide lock immediately before starting this thread.
        for attempt in range(30):
            try:
                guard=operations.exclusive(STATE.parent); guard.__enter__(); break
            except RuntimeError:
                if attempt==29: raise
                time.sleep(.1)
        try:
            with LOCK:
                latest=journal.load(STATE)
                if latest.get('task_id') != task or latest.get('current_round') != (str(log) if log else None):
                    return
            if action=='audit':
                report('核对视频类型',0,0)
                scan.refresh_unverified_videos(snapshot['items'])
                changes = {'items': snapshot['items'], 'status': snapshot['status'], 'startup_status': None, 'last_error': ''}
                if snapshot['status'] == 'organized':
                    signatures={}
                    reconcile.verify(log, lambda stage,n,total:report('核验上次整理',n,total),signatures)
                    result=reconcile.summary(snapshot,log)
                    result.update(verified=True, changed_files=0, audit_only=True, excerpts=journal.load(log).get('excerpts', []))
                    changes.update(last_result=result, verified_signatures=signatures)
                write_progress(task,'完成核对',1,1,True)
                update_task(task,**changes)
            elif action in ('confirm','resume'):
                if not log.exists():
                    report('建立原始清单',0,0)
                    operations.create_round(snapshot,log,report)
                # Keep old export history for recovery. Filing never renders a copy.
                excerpts = journal.load(log).get('excerpts', [])
                journal.record_run(log,task,action,'running')
                if action == 'resume':
                    report('核对中断记录',0,0)
                    operations.verify_round_sources(snapshot, log)
                    reconcile.recover_interrupted_steps(log)
                signatures={}
                count=reconcile.execute(snapshot,log,report,signatures)
                result=reconcile.summary(snapshot,log)
                result.update({'verified':True,'changed_files':count, 'excerpts':excerpts})
                journal.record_run(log,task,action,'complete',count=count)
                write_progress(task,'完成核对',1,1,True)
                update_task(task,status='organized',last_result=result,last_error='',finished=False,verified_signatures=signatures)
            else:
                if not log.is_file(): raise RuntimeError('恢复记录缺失，未执行还原')
                journal.record_run(log,task,action,'running')
                errors=operations.restore_and_verify(log,report)
                if errors: raise RuntimeError('\n'.join(errors))
                journal.record_run(log,task,action,'complete')
                write_progress(task,'完成核对',1,1,True)
                with LOCK:
                    data=journal.load(STATE)
                    if data.get('task_id')==task:
                        data.update(status='awaiting_visual_review',last_error='',finished=False,last_result=None)
                        data.pop('current_round',None)
                        data.pop('archive_layout',None)
                        data.pop('verified_signatures',None)
                        journal.save(STATE,data)
        except Exception as error:
            if action != 'audit' and log.is_file():
                try:
                    journal.record_run(log, task, action, 'failed', error=str(error))
                except (OSError, ValueError, KeyError):
                    pass
            raise
        finally:
            guard.__exit__(None,None,None)
    except Exception as e:
        with LOCK:
            data=journal.load(STATE)
            if data.get('task_id')==task:
                data['status']='operation_failed'; data['last_error']=str(e); data['last_action']=action
                if not log or not log.exists(): data.pop('current_round',None)
                journal.save(STATE,data)

class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self,*_): pass
    def send_bytes(self,status,body,content_type='application/json; charset=utf-8'):
        self.send_response(status); self.send_header('Content-Type',content_type)
        self.send_header('Cache-Control','no-store'); self.send_header('X-Content-Type-Options','nosniff')
        self.send_header('Content-Length',str(len(body)))
        try:
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            # Changing desks cancels any outstanding thumbnail requests.
            self.close_connection = True
    def respond(self,status,obj): return self.send_bytes(status,json.dumps(obj,ensure_ascii=False).encode())
    def stream_live(self, photo_id):
        if len(photo_id)!=20 or any(c not in '0123456789abcdef' for c in photo_id): return self.send_error(404)
        data=journal.load(STATE); byid={x.get('id'):x for x in data['items']}
        photo=byid.get(photo_id); video=byid.get(photo.get('paired_id')) if photo else None
        if not photo or photo.get('kind')!='photo' or not video or video.get('kind')!='live_attachment' or video.get('paired_id')!=photo_id:
            return self.send_error(404)
        source=video['path']; location=source; log=data.get('current_round'); expected=video.get('sha256')
        if log:
            logpath=Path(log)
            if logpath.parent!=STATE.parent/'rounds' or logpath.is_symlink() or not logpath.is_file(): return self.send_error(409)
            op=next((o for o in journal.load(logpath)['operations'] if o['source']==source),None)
            if op: expected=op['sha256']
            if op and op['state']=='moved': location=op['destination']
            elif op and op['state'] not in ('planned','restored'): return self.send_error(409)
        path=Path(location); journal.check_parents(path)
        if path.is_symlink() or not path.is_file(): return self.send_error(404)
        return self.stream_mp4(live_preview.preview(path,video['id'],expected))

    def stream_mp4(self, path):
        with open(path,'rb') as f:
            total=os.fstat(f.fileno()).st_size
            if total<=0: return self.send_error(404)
            start,end=0,total-1; header=self.headers.get('Range')
            if header:
                match=re.fullmatch(r'bytes=(\d*)-(\d*)',header.strip())
                if not match or not any(match.groups()): return self.send_error(416)
                left,right=match.groups()
                if not left:
                    length=int(right)
                    if length<=0: return self.send_error(416)
                    start=max(total-length,0)
                else:
                    start=int(left); end=min(int(right),total-1) if right else total-1
                if start>=total or end<start: return self.send_error(416)
            self.send_response(206 if header else 200)
            self.send_header('Content-Type','video/mp4')
            self.send_header('Accept-Ranges','bytes'); self.send_header('Cache-Control','no-store')
            self.send_header('Content-Length',str(end-start+1))
            if header: self.send_header('Content-Range','bytes %d-%d/%d'%(start,end,total))
            self.end_headers(); f.seek(start); remaining=end-start+1
            try:
                while remaining:
                    block=f.read(min(131072,remaining))
                    if not block: break
                    self.wfile.write(block); remaining-=len(block)
            except (BrokenPipeError,ConnectionResetError,ConnectionAbortedError): pass
    def send_page(self, page):
        diagnostics = (ASSETS/'diagnostics.js').read_bytes()
        help_script = (ASSETS/'review-help.js').read_bytes()
        page = page.replace(b'</head>', b'<script>'+diagnostics+b'\n'+help_script+b'</script></head>', 1)
        return self.send_bytes(200, page, 'text/html; charset=utf-8')

    def do_GET(self):
        parts=urlparse(self.path)
        path=parts.path; base='/'+TOKEN+'/'
        if path==base:
            query = parse_qs(parts.query, keep_blank_values=True)
            inventory = False
            if query.get('events') == ['1'] and 'library' not in query and 'curating' not in query:
                try:
                    import event_desk
                    run = journal.event_run(HERE)
                    inventory = not run and event_desk.initial_scan() is not None
                except (OSError, ValueError, TypeError):
                    return self.send_error(503)
                if run:
                    self.send_response(302)
                    self.send_header('Location', base + '?curating=' + run)
                    self.send_header('Cache-Control', 'no-store')
                    self.end_headers()
                    return
            if 'curating' in query or inventory:
                header = (ASSETS/'review_v2.html').read_bytes().split(b'</header>',1)[0]
                page = header.replace('照片审核台'.encode(),'选片台'.encode())+b'</header>'
                # Paint the progress view in the initial document. A cold browser
                # can defer execution of a separate script past the entire scan.
                page += (ASSETS/'curation.html').read_bytes().replace(
                    b'<script src="activity.js"></script>',
                    b'<script>' + (ASSETS/'activity.js').read_bytes() + b'</script>')
                return self.send_page(page)
            player = b''
            if query.get('video') == ['1']:
                player = b'<script src="video-review.js"></script>'
            page=(ASSETS/'review_v2.html').read_bytes().replace(
                b'</body>', b'<link rel="stylesheet" href="feedback-picker.css"><link rel="stylesheet" href="feedback.css">'
                b'<script src="live.js"></script>' + player +
                b'<script src="feedback-picker.js"></script><script src="feedback.js"></script></body>')
            if query.get('next') == ['1']:
                page = page.replace(b'<html ', b'<html data-next ', 1)
                if player:
                    page = page.replace(b'video-review.js', b'next-video.js').replace(b'video-review.css', b'next-video.css')
            if query.get('events') == ['1'] and not query.get('library'):
                page = page.replace(b'<html ', b'<html data-events ', 1)
                page = page.replace(b'video-review.css', b'next-video.css').replace(
                    b'</head>', b'<link rel="stylesheet" href="events.css"><link rel="stylesheet" href="activity.css"></head>')
                page = page.split(b'<script src="live.js">',1)[0] + (
                    b'<script src="live.js"></script><script src="next-video.js"></script>'
                    b'<script src="activity.js"></script><script src="events.js"></script><script src="feedback-picker.js"></script>'
                    b'<script src="feedback.js"></script></body></html>')
            if query.get('library') == ['1']:
                page = page.split(b'</header>', 1)[0].replace(
                    b'</head>', b'<link rel="stylesheet" href="highlights.css"></head>')
                page += b'</header><main id="app"></main><script src="highlights.js"></script></body></html>'
            return self.send_page(page)
        if path == base + 'review-help':
            import review_help
            try:
                return self.respond(200,review_help.status())
            except (OSError, RuntimeError, ValueError, TypeError, KeyError):
                return self.respond(409, {})
        if path == base + 'event-run':
            try:
                import video_jobs
                return self.respond(200, {'run': journal.event_run(HERE), 'preview': video_jobs.local_active()})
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
                    return self.respond(410, {'run':journal.event_run(HERE),
                                              'error':'已开始新一轮筛选，请查看最新的进度页。'})
                if 'peek' in query:
                    latest, stamp = PROGRESS_VIEW
                    return self.respond(200,dict(listening=latest==key and time.monotonic()-stamp<12))
                PROGRESS_VIEW = (key,time.monotonic())
                return self.respond(200,dict(progress,now=time.time()))
            except (OSError, ValueError, RuntimeError):
                return self.respond(503,{'error':'正在重新读取进度。'})
        if path == base + 'event-activity' or path.startswith(base + 'event-clip/'):
            import event_desk
            try:
                if path.startswith(base + 'event-clip/'):
                    clip = event_desk.live_clip(path[len(base+'event-clip/'):])
                    return self.stream_mp4(clip) if clip else self.send_error(404)
                query = parse_qs(parts.query)
                assessed = None
                if 'run' in query:
                    import curation
                    state = curation.load()
                    if query['run'] != [state.get('run')] or not curation.event_mode(state):
                        return self.respond(410, {})
                    assessed = state.get('reviewed_videos', [])
                    activity = [state['run'], assessed, *(state['rows'].get(k, {}).get('done') for k in ('poster','preview'))]
                else:
                    import video_jobs
                    job = video_jobs.status()
                    activity = [job.get(k) for k in ('job','phase','done','active')]
                result = event_desk.live_snapshot(query.get('since', [''])[0], activity, assessed)
                return self.respond(200, result)
            except (OSError, KeyError, ValueError, RuntimeError, TypeError):
                return self.respond(409, {})
        if path == base + 'events':
            import event_desk
            try:
                scan_progress = event_desk.initial_scan()
                if scan_progress is not None:
                    return self.respond(200, dict(status='scanning', initial_scan=scan_progress))
                with LOCK:
                    if not STATE.is_file():
                        return self.respond(409, {'error':'请先打开事件整理并建立素材清单。'})
                    data = journal.load(STATE)
                import video_jobs
                result = event_desk.desk(data)
                result['curating'] = journal.event_run(HERE)
                if not result['curating']:
                    import curation
                    try:
                        receipt = curation.load()
                        if receipt.get('status') == 'ready' and receipt.get('timing'):
                            result['report'] = {k: receipt.get(k) for k in ('timing', 'rows', 'status', 'counts', 'run')}
                    except (OSError, ValueError, TypeError, AttributeError):
                        pass
                if result.get('video') is not None:
                    result['video']['preparation'] = video_jobs.status()
                return self.respond(200, result)
            except (ValueError, RuntimeError, OSError, TypeError, KeyError) as exc:
                return self.respond(409, {'error':'暂时无法读取事件。'+str(exc)})
        if path.startswith(base+'library-export/'):
            import library_export
            entry=library_export.status(path[len(base+'library-export/'):])
            return self.respond(200,entry) if entry else self.respond(404,{'error':'找不到这次导出记录。'})
        if path == base + 'highlights':
            import highlights
            try:
                return self.respond(200, highlights.index(by_event=parse_qs(parts.query).get('events')==['1']))
            except (ValueError, RuntimeError, OSError, TypeError, KeyError):
                return self.respond(409, {'error':'暂时无法读取素材库，请检查整理状态后刷新。'})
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
        if path in {base + f for f in ('feedback.css', 'feedback-picker.css', 'feedback.js', 'feedback-picker.js',
                                       'video-review.js', 'video-review.css', 'next-video.js', 'next-video.css',
                                       'events.js', 'events.css', 'activity.js', 'activity.css', 'highlights.js', 'highlights.css')}:
            mime = 'text/css' if path.endswith('.css') else 'text/javascript'
            return self.send_bytes(200, (ASSETS / path[len(base):]).read_bytes(), mime + '; charset=utf-8')
        if path.startswith(base + 'event-frame/'):
            import event_desk
            import video_jobs
            try:
                match = re.fullmatch(r'([0-9a-f]{20})/([0-9]|1[0-9]|2[01])', path[len(base+'event-frame/'):])
                if match:
                    clip = video_jobs.status().get('clip')
                    if not clip:
                        import curation
                        state = curation.load()
                        if state.get('status')=='review' and curation.event_mode(state):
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
                return self.respond(503, {'error':'正在同步视频进度。'})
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
            parts = path[len(base + 'video-waveform/'):].split('/')
            if len(parts) != 2 or not re.fullmatch('[a-f0-9]{20}', parts[0]) or not re.fullmatch('[a-f0-9]{64}', parts[1]):
                return self.respond(404, dict(status='failed', duration=0, peaks=[], reason='视频标识无效。'))
            try:
                import video_waveform
                return self.respond(200, video_waveform.waveform(*parts))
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
            return self.respond(200, {'workspace': str(HERE.parent), 'protocol': APP_PROTOCOL,
                                      'revision': LOADED_REVISION})
        if path==base+'live.js': return self.send_bytes(200,(ASSETS/'live.js').read_bytes(),'text/javascript; charset=utf-8')
        if path.startswith(base+'burst-gif/'):
            try:
                file = burst_gif.output_file(HERE, path[len(base+'burst-gif/'):])
                if file.is_file(): return self.send_bytes(200, file.read_bytes(), 'image/gif')
            except (OSError, ValueError):
                pass
            return self.send_error(404)
        if path.startswith(base+'event-preview/'):
            import event_desk
            try:
                asset = event_desk.preview(path[len(base+'event-preview/'):])
                if asset:
                    return self.stream_mp4(asset)
                return self.send_error(404)
            except (OSError, ValueError, RuntimeError, KeyError, TypeError, StopIteration, subprocess.SubprocessError):
                return self.respond(422, {'error':'暂时无法播放此文件。'})
        if path.startswith(base+'live/'):
            try: return self.stream_live(path[len(base+'live/'):])
            except (ImportError,SyntaxError,OSError,ValueError,RuntimeError,KeyError,StopIteration,subprocess.SubprocessError):
                return self.respond(422, {'error':'实况预览暂时不可用。'})
        if path==base+'state':
            try:
                if not STATE.exists():
                    return self.respond(200, {'status':'not_started','items':[],'groups':[],
                                              'standalone_video':(HERE/'video-review.json').is_file()})
                with LOCK: data=journal.load(STATE)
                data.pop('feedback_threads', None)
                # The worker publishes the round after recording the busy state.
                # Let progress polling continue through that window.
                editing = data['status'] in ('awaiting_visual_review','adjusting','organized')
                data['mixed_video'] = video_api().confirmation(data) if editing and has_videos(data) else None
                if data['mixed_video']:
                    import video_jobs
                    data['mixed_video']['preparing'] = video_jobs.status()['active']
                if data['mixed_video'] and data['mixed_video']['unprepared']:
                    import video_context
                    data['mixed_video']['speech_ready'] = video_context._speech_ready()
                data.pop('video_review', None)  # filmstrips belong to /video-state only
                log=data.get('current_round')
                if log and Path(log).parent==STATE.parent/'rounds' and Path(log).is_file():
                    data['current_summary']=reconcile.summary(data,log)
                    data['archive_map']={o['source']:o['destination'] for o in journal.load(log)['operations'] if o['state']=='moved'}
                data['kept_archive_candidates'] = sum(
                    item['kind'] == 'photo' and not item.get('user_hold')
                    and reconcile.photo_category(item, True) == KEEP_PHOTOS
                    for item in data['items']
                )
                signatures=data.pop('verified_signatures',{})
                if data.get('status')=='organized' and signatures:
                    for name, expected in signatures.items():
                        try:
                            st=Path(name).lstat()
                            if [st.st_ino,st.st_size,st.st_mtime_ns]!=expected: raise OSError('文件已改变')
                        except OSError:
                            data.update(status='operation_failed',last_error='已核验文件缺失或发生改变：'+name+'。请检查文件，再尝试还原。')
                            break
                    if data['status']=='organized':
                        for source in data.get('archive_map',{}):
                            p=Path(source)
                            if p.exists() or p.is_symlink():
                                data.update(status='operation_failed',last_error='原路径被占用，不能覆盖：'+source)
                                break
                if data['status'] in ('organizing','restoring','auditing'):
                    progress_path=STATE.parent/'work-progress.json'
                    if progress_path.exists():
                        p=journal.load(progress_path)
                        if p.get('task_id')==data.get('task_id'): data['progress']=p
                byid={x.get('id'):x for x in data['items']}
                for item in data['items']:
                    if item.get('kind')=='live_attachment':
                        photo=byid.get(item.get('paired_id'))
                        if not photo or photo.get('kind')!='photo' or photo.get('paired_id')!=item.get('id'):
                            item['kind']='video_unverified'; item['reason']='配对信息不完整，不会自动移动。'
                attach_live_advice(data)
                return self.respond(200,data)
            except (OSError,ValueError,KeyError,RuntimeError) as e: return self.respond(500,{'error':str(e)})
        prefix=base+'preview/'
        if path.startswith(prefix):
            name=path[len(prefix):]
            if len(name)==20 and all(c in '0123456789abcdef' for c in name):
                img=HERE/'previews'/(name+'.jpg')
                if img.is_symlink() or img.parent.is_symlink():
                    return self.send_error(404)
                if WINDOWS and img.is_file() and STATE.is_file():
                    try:
                        import preview_media
                        img=preview_media.thumbnail(journal.load(STATE),name,img)
                    except (OSError,RuntimeError,ValueError,KeyError,TypeError,StopIteration,subprocess.SubprocessError):
                        pass
                if img.is_file(): return self.send_bytes(200,img.read_bytes(),'image/jpeg')
        self.send_error(404)
    def do_POST(self):
        if self.headers.get('Origin')!='http://127.0.0.1:'+str(self.server.server_port): return self.send_error(403)
        base='/'+TOKEN+'/'; action=self.path[len(base):] if self.path.startswith(base) else ''
        video_action = action.removeprefix('video/') if action.startswith('video/') else None
        if video_action is None and action not in ('review-help','diagnostics','event-clip','event-progress','event-movie','library-export','feedback','selection','selection_batch','hold','reset','confirm','resume','restore','restart','strength','open_folder','continue','end','live_mode','live_mode_all','burst_export','video_kind','kept_archive'): return self.send_error(404)
        try:
            size=int(self.headers.get('Content-Length','0'))
            limit = 8 * 1024**2 if video_action == 'subtitles' or action in ('event-movie','library-export') else 100000
            if not 0<size<limit: return self.send_error(400)
            payload=json.loads(self.rfile.read(size)); launch=None
            if not isinstance(payload, dict): return self.send_error(400)
            if action == 'review-help':
                import review_help
                try:
                    with LOCK:
                        result = review_help.handle(payload)
                    return self.respond(200,result)
                except (OSError, RuntimeError, ValueError, TypeError, KeyError) as error:
                    return self.respond(409,dict(error='unfinished' if str(error)=='unfinished' else 'changed'))
            if action == 'diagnostics':
                import curation_diagnostics
                if not isinstance(payload.get('events', []), list):
                    return self.send_error(400)
                try:
                    archive = curation_diagnostics.bundle(HERE, payload)
                except Exception:
                    return self.respond(503, {'error':'暂时无法生成诊断包。'})
                return self.send_bytes(200, archive, 'application/zip')
            # A previous tab may still show editing controls when a run starts.
            if action not in ('restore','resume','open_folder','continue') and journal.event_run(HERE):
                return self.respond(409, {'error':'事件分析尚未核验，当前仅可预览。'})
            if action == 'library-export':
                import library_export
                return self.respond(202, library_export.start(payload))
            if action == 'event-movie':
                import event_movie
                if set(payload)=={'close'} and re.fullmatch('[a-f0-9]{40}', str(payload['close'])):
                    event_movie.close_preview(payload['close'])
                    return self.respond(200, {'closed': True})
                if 'assist' in payload:
                    import movie_assist
                    return self.respond(200,movie_assist.handle(payload))
                keys=payload.get('tiles')
                mode=payload.get('mode','render')
                brief=event_movie.movie_brief.clean(payload.get('brief',''))
                ticket=payload.get('ticket','')
                style = payload.get('style', 'memory')
                if (set(payload)-{'tiles','by_event','style','mode','brief','ticket'}
                        or mode not in ('render','estimate','request')
                        or not isinstance(ticket,str) or (ticket and not re.fullmatch('[a-f0-9]{12}',ticket))
                        or not isinstance(style, str) or style not in event_movie.STYLES
                        or type(payload.get('by_event')) is not bool
                        or not isinstance(keys,list) or not keys or
                        any(not isinstance(k,str) or not re.fullmatch('[a-f0-9]{64}',k) for k in keys)
                        or len(set(keys))!=len(keys)):
                    return self.respond(400, {'error':'请刷新精选素材库，勾选要用的素材后再成片。'})
                keys=tuple(sorted(keys))
                if mode!='render':
                    return self.respond(200,event_movie.describe(keys,payload['by_event'],brief,ticket,mode=='request'))
                return self.respond(202, event_movie.start_preview(keys,by_event=payload['by_event'],
                                    style=style,brief=brief,ticket=ticket))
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
                    if video_action=='begin':
                        import video_jobs
                        return self.respond(202,video_jobs.begin(payload))
                    if video_action=='prepare':
                        import video_jobs
                        if video_jobs.status()['active']:
                            return self.respond(202,dict(video_api().desk_state(),preparation=video_jobs.status()))
                    return self.respond(200, video_api().desk_state(video_api().update(video_action, payload)))
                except BlockingIOError:
                    if video_action in ('prepare','begin'):
                        import video_jobs
                        progress=video_jobs.status()
                        if progress['active']:
                            return self.respond(202,progress if video_action=='begin' else dict(video_api().desk_state(),preparation=progress))
                    return self.respond(409, {'error': '另一项操作正在保存，请稍后再试。'})
                except (RuntimeError, ValueError, OSError) as error:
                    return self.respond(409, {'error': str(error)})
            if action == 'burst_export':
                with operations.exclusive(STATE.parent):
                    data = journal.load(STATE)
                    if data['status'] not in ('awaiting_visual_review','adjusting','organized'):
                        return self.respond(409, {'error':'当前操作结束后即可生成连拍 GIF。'})
                    identifier = payload.get('id')
                    burst_gif.export(HERE, data, identifier)
                return self.respond(200, {'path': 'burst-gif/' + identifier})
            # An AI batch can briefly own the journal. Preserve the user's next click.
            saving_photo=action in ('selection','selection_batch','hold','live_mode','live_mode_all')
            with LOCK, operations.exclusive(STATE.parent,wait=saving_photo):
                data=journal.load(STATE); status=data['status']
                if action not in ('restore','resume','open_folder','continue') and journal.event_run(HERE):
                    return self.respond(409, {'error':'事件分析尚未核验，当前仅可预览。'})
                if action=='event-clip':
                    import event_desk
                    return self.respond(200,event_desk.assign_clip(data,payload))
                if action=='event-progress':
                    import event_desk
                    return self.respond(200,event_desk.mark(data,payload))
                if action=='open_folder':
                    open_folder(data['roots'][0])
                    return self.respond(200,{'opened':True})
                if action=='continue' and status=='organized':
                    data.update(status='adjusting',finished=False); journal.save(STATE,data)
                    return self.respond(200,{'saved':True})
                if action == 'kept_archive' and status in ('awaiting_visual_review', 'adjusting'):
                    if type(payload.get('enabled')) is not bool or data.get('archive_layout') == 'unified-v1':
                        return self.send_error(400)
                    data['archive_kept_photos'] = payload['enabled']
                    journal.save(STATE, data)
                    return self.respond(200, {'saved': True})
                if action=='end' and status=='organized':
                    log=data.get('current_round')
                    if log and Path(log).is_file():
                        pending = reconcile.summary(data, log)
                        if pending['live_pending'] or pending['videos_pending'] or pending['kept_photos_pending']:
                            return self.respond(409, {'error':'还有待归档的素材，请点击“继续调整”，然后确认整理。'})
                    data['finished']=True; journal.save(STATE,data)
                    return self.respond(200,{'saved':True})
                if action == 'video_kind' and status in ('awaiting_visual_review', 'adjusting'):
                    item = next((entry for entry in data['items'] if entry['id'] == payload.get('id')), None)
                    independent = payload.get('independent')
                    if item and independent is True and item['kind'] == 'video_unverified' and item.get('video_metadata', {}).get('has_video_stream'):
                        item.update(manual_independent_video=True, kind='video', reason='由你标为独立视频')
                    elif item and independent is False and item.get('manual_independent_video') and item['kind'] == 'video':
                        log = data.get('current_round')
                        if log and any(op['source'] == item['path'] and op['state'] == 'moved'
                                       for op in journal.load(log)['operations']):
                            return self.respond(409, {'error':'此视频已归档，可通过一键还原恢复。'})
                        item.pop('manual_independent_video')
                        item.pop('video_choice', None)
                        item['kind'] = 'video_unverified'
                        scan.classify_unverified_videos(data['items'])
                    else:
                        return self.respond(409, {'error':'请选择类型待确认、且带有可读视频轨的文件。'})
                    if 'video_review' in data:
                        data['video_review']['revision'] += 1
                        data['video_review']['reviewed'] = False
                    journal.save(STATE, data)
                    return self.respond(200, {'saved': True})
                if action=='strength' and status in ('awaiting_visual_review','adjusting') and payload.get('value') in ('light','smart','strict'):
                    data['desired_strength']=payload['value']; journal.save(STATE,data)
                    return self.respond(200,{'saved':True})
                if action=='selection' and status in ('awaiting_visual_review','adjusting'):
                    for item in data['items']:
                        if item['id']==payload.get('id') and item['kind']=='photo' and isinstance(payload.get('selection'),bool):
                            set_selection(item, payload['selection'], True); journal.save(STATE,data)
                            return self.respond(200,{'saved':True})
                if action=='hold' and status in ('awaiting_visual_review','adjusting'):
                    for item in data['items']:
                        if item['id']==payload.get('id') and item['kind']=='photo' and isinstance(payload.get('hold'), bool):
                            set_hold(item, payload['hold']); journal.save(STATE,data)
                            return self.respond(200,{'saved':True})
                if action=='selection_batch' and status in ('awaiting_visual_review','adjusting'):
                    ids=payload.get('ids'); selection=payload.get('selection')
                    if not isinstance(ids,list) or not ids or len(ids)>10000 or not isinstance(selection,bool) or any(not isinstance(i,str) for i in ids):
                        return self.send_error(400)
                    photos={x['id']:x for x in data['items'] if x.get('kind')=='photo'}
                    if len(set(ids))!=len(ids) or any(i not in photos for i in ids): return self.send_error(400)
                    for id in ids:
                        set_selection(photos[id], selection, True)
                    journal.save(STATE,data); return self.respond(200,{'saved':True,'count':len(ids)})
                if action in ('live_mode','live_mode_all') and status in ('awaiting_visual_review','adjusting') and payload.get('value') in ('complete','static'):
                    byid={x.get('id'):x for x in data['items']}
                    changed=0
                    for item in data['items']:
                        if item.get('kind')!='photo' or (action=='live_mode' and item.get('id')!=payload.get('id')): continue
                        video=byid.get(item.get('paired_id'))
                        if video and video.get('kind')=='live_attachment' and video.get('paired_id')==item.get('id'):
                            item['live_mode']=payload['value']; changed+=1
                    if not changed: return self.send_error(404)
                    journal.save(STATE,data); return self.respond(200,{'saved':True,'count':changed})
                if action=='reset' and status in ('awaiting_visual_review','adjusting'):
                    attach_live_advice(data)
                    for item in data['items']:
                        if item['kind']=='photo':
                            protect=item.pop('live_sound_keep',False)
                            item.pop('live_sound_advice',None)
                            set_selection(item, True if protect or item['recommendation'] is None else item['recommendation'], False)
                    journal.save(STATE,data); return self.respond(200,{'saved':True})
                if action=='confirm' and status in ('awaiting_visual_review','adjusting'):
                    video_only = (not data.get('errors') and data['items']
                                  and all(i['kind'] in ('video', 'other') for i in data['items'])
                                  and (video_api().confirmation(data) or {}).get('ready'))
                    event_confirm = 'event_token' in payload
                    if event_confirm and not any(i['kind']=='photo' for i in data['items']):
                        video_only = True
                    if not video_only and (not data.get('analysis_complete') or data.get('desired_strength', 'smart') != data.get('review_strength', 'smart')):
                        return self.respond(409, {'error':'请等待 Codex 发布当前筛选标准的画面判断。'})
                    if event_confirm:
                        if payload.get('layout') != 'unified-v1' or (
                                data.get('current_round') and data.get('archive_layout') != 'unified-v1'):
                            raise ValueError('旧版归档请先完成调整或一键还原，再从事件整理开始。')
                        import event_desk
                        event_desk.confirm(data,payload)
                        data['archive_layout'] = 'unified-v1'
                    else:
                        if payload.get('layout') != data.get('archive_layout') or payload.get('excerpt_ids'):
                            raise ValueError('整理方式已更新，请刷新页面并核对归档位置。')
                        if has_videos(data) or payload.get('scope') is not None or payload.get('mixed_token'):
                            video_api().bind_choices(data, payload)
                    snapshot=copy.deepcopy(data)
                    if not data.get('current_round'):
                        rounds=STATE.parent/'rounds'; rounds.mkdir(exist_ok=True)
                        data['current_round']=str(rounds/(uuid.uuid4().hex+'.json'))
                    log=Path(data['current_round'])
                    if log.parent!=STATE.parent/'rounds' or log.is_symlink(): return self.send_error(400)
                    task=uuid.uuid4().hex; data.update(status='organizing',task_id=task,last_error='',last_action='confirm')
                    journal.save(STATE,data); launch=(task,action,snapshot,log)
                elif action=='resume' and status=='operation_failed' and data.get('last_action') in ('confirm','resume') and data.get('current_round'):
                    log=Path(data['current_round'])
                    if log.parent!=STATE.parent/'rounds' or log.is_symlink() or not log.is_file(): return self.send_error(400)
                    task=uuid.uuid4().hex; data.update(status='organizing',task_id=task,last_error='',last_action=action)
                    journal.save(STATE,data); launch=(task,action,copy.deepcopy(data),log)
                elif action in ('restore','restart') and status in ('organized','adjusting','operation_failed') and data.get('current_round'):
                    log=Path(data['current_round'])
                    if log.parent!=STATE.parent/'rounds' or log.is_symlink(): return self.send_error(400)
                    task=uuid.uuid4().hex; data.update(status='restoring',task_id=task,last_error='',last_action=action)
                    journal.save(STATE,data); launch=(task,action,copy.deepcopy(data),log)
                elif action=='continue' and status=='operation_failed' and not data.get('current_round'):
                    data.update(status='awaiting_visual_review',last_error=''); journal.save(STATE,data)
                    return self.respond(200,{'saved':True})
                else:
                    return self.respond(409,{'error':'当前状态不支持此操作，请刷新页面。'})
            if launch:
                threading.Thread(target=worker,args=launch,daemon=True).start()
                return self.respond(202,{'started':True})
        except (OSError,ValueError,KeyError,RuntimeError,subprocess.SubprocessError) as e:
            return self.respond(409,{'error':str(e)})

def mark_interrupted():
    if not STATE.exists(): return
    try:
        with operations.exclusive(STATE.parent):
            data=journal.load(STATE)
            if data.get('status') in ('organizing','restoring'):
                data.update(status='operation_failed',last_error='上次操作中断，请核对后继续执行或一键还原。')
                journal.save(STATE,data)
            elif data.get('status')=='auditing':
                data['status']=data.pop('startup_status',None) or 'organized'
                journal.save(STATE,data)
    except RuntimeError:
        pass  # Another instance is still processing.

def start_audit():
    if not STATE.is_file():
        return
    try:
        with LOCK, operations.exclusive(STATE.parent):
            data=journal.load(STATE)
            status = data['status']
            log = Path(data['current_round']) if data.get('current_round') else None
            if status == 'organized' and not log:
                return
            if status != 'organized' and (
                status not in ('awaiting_visual_review', 'adjusting') or not any(
                    item['kind'] == 'video_unverified' and item.get('sha256')
                    and 'has_video_stream' not in item.get('video_metadata', {}) for item in data['items']
                )
            ):
                return
            if log and (log.parent!=STATE.parent/'rounds' or log.is_symlink() or not log.is_file()):
                data.update(status='operation_failed',last_error='整理记录缺失，无法核验。'); journal.save(STATE,data); return
            snapshot=copy.deepcopy(data); task=uuid.uuid4().hex
            data.update(status='auditing',startup_status=status,task_id=task,last_action='audit',last_error='')
            journal.save(STATE,data)
        threading.Thread(target=worker,args=(task,'audit',snapshot,log),daemon=True).start()
    except (OSError,RuntimeError,ValueError):
        pass

def main():
    import webbrowser
    parser = argparse.ArgumentParser()
    parser.add_argument('--no-open', action='store_true')
    args = parser.parse_args()
    address_file = HERE / 'service.url'
    guard = file_lock(HERE / f'server-v{APP_PROTOCOL}.lock')
    try:
        guard.__enter__()
    except BlockingIOError:
        if not args.no_open and address_file.is_file():
            try:
                url = service_address(HERE)
                with urlopen(url + 'health', timeout=1) as response:
                    health = json.load(response)
                    if (health.get('workspace') == str(HERE.parent) and health.get('protocol') == APP_PROTOCOL
                            and LOADED_REVISION and health.get('revision') == LOADED_REVISION):
                        webbrowser.open(url)
                    else:
                        print('请在整理或还原结束后退出旧审核台服务，再重新打开。')
            except (OSError, ValueError):
                print('审核台尚未就绪，请稍后重试。')
        return
    try:
        mark_interrupted()
        start_audit()
        with http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler) as server:
            url = f'http://127.0.0.1:{server.server_port}/{TOKEN}/'
            with staged_file(address_file) as temp:
                temp.write_text(url)
            print(url, flush=True)
            if not args.no_open:
                webbrowser.open(url)
            try:
                server.serve_forever()
            except KeyboardInterrupt:
                pass
    finally:
        guard.__exit__(None, None, None)

if __name__=='__main__': main()
