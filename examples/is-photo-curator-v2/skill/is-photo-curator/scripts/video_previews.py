"""Create still previews only; never edit source videos."""
import subprocess
import os
import journal
from platform_io import STATE_FILENAME, Path, run_media_process

HERE = Path(__file__).resolve().parent

def main(progress=None):
    state = journal.load(HERE / STATE_FILENAME)
    round_path = state.get('current_round')
    ops = {o['source']:o for o in journal.load(round_path)['operations']} if round_path else {}
    videos = [x for x in state['items'] if x['kind'] in ('video','video_unverified','live_attachment')]
    failures = []
    for i, item in enumerate(videos, 1):
        op = ops.get(item['path'])
        src = Path(op['destination'] if op and op['state'] == 'moved' else item['path'])
        output = HERE / 'previews' / (item['id'] + '.jpg')
        if not output.exists() or not output.stat().st_size:
            try:
                for second in ('0.3', '0'):
                    result = run_media_process(['ffmpeg','-nostdin','-v','error','-ss',second,'-i',os.fspath(src),'-frames:v','1','-vf','scale=640:640:force_original_aspect_ratio=decrease','-y',os.fspath(output)],stdout=subprocess.DEVNULL,stderr=subprocess.PIPE,timeout=30)
                    if not result.returncode and output.exists() and output.stat().st_size:
                        break
                if not output.exists() or output.stat().st_size == 0: raise RuntimeError('未生成画面')
            except (OSError, subprocess.SubprocessError, RuntimeError) as e:
                failures.append({'id':item['id'], 'reason':str(e)})
        if progress:
            progress(i,len(videos),len(failures))
        journal.save(HERE/'video-preview-progress.json', {'done':i,'total':len(videos),'failures':failures})
    print('视频预览',len(videos),'失败',len(failures),flush=True)

if __name__ == '__main__': main()
