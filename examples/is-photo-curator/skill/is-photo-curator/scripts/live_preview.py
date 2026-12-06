"""Generate a browser-compatible, disposable preview; original video is untouched."""
import os
from platform_io import Path
import subprocess
import threading
import uuid
import journal

HERE=Path(__file__).resolve().parent
LOCKS={}
LOCKS_GUARD=threading.Lock()

def preview(source, video_id, expected_hash=None):
    source=Path(source)
    digest=journal.digest(source)
    if expected_hash and digest!=expected_hash: raise RuntimeError('实况视频内容已改变，无法播放预览')
    folder=HERE/'live_previews'; folder.mkdir(exist_ok=True)
    target=folder/(video_id+'-'+digest[:20]+'-avc.mp4')
    with LOCKS_GUARD: lock=LOCKS.setdefault(str(target),threading.Lock())
    with lock:
        if target.is_file() and target.stat().st_size>0: return target
        temp=folder/(video_id+'-'+uuid.uuid4().hex+'.tmp.mp4')
        try:
            result=subprocess.run(['ffmpeg','-nostdin','-v','error','-i',os.fspath(source),'-map','0:v:0','-map','0:a?',
                '-vf','scale=960:960:force_original_aspect_ratio=decrease:force_divisible_by=2',
                '-c:v','libx264','-preset','veryfast','-crf','24','-pix_fmt','yuv420p','-profile:v','baseline',
                '-c:a','aac','-movflags','+faststart','-threads','2','-y',os.fspath(temp)],
                stdout=subprocess.DEVNULL,stderr=subprocess.PIPE,timeout=120)
            if result.returncode or not temp.is_file() or temp.stat().st_size==0:
                raise RuntimeError('无法生成实况播放预览：'+result.stderr.decode('utf-8','replace')[-400:])
            if journal.digest(source)!=digest: raise RuntimeError('生成预览期间视频发生变化')
            os.replace(temp,target)
            return target
        finally:
            if temp.exists(): temp.unlink()
