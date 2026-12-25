"""Build local movie timelines from the checked, server-resolved highlight tiles."""
import math
import os
import sys

import highlights
import video_export as media

STYLES = ('memory', 'reel', 'diary')
FPS = 30
W, H = 1920, 1080


def trim_moment(shot, frames):
    lo,hi=shot['at'],shot['end']
    seconds=frames/FPS
    moment=shot.get('moment',(lo+hi)/2)
    shot['at']=min(hi-seconds,max(lo,moment-seconds*.46))
    shot['end']=min(hi,shot['at']+seconds)
    shot['trimmed']=True


def speed_note(shots):
    routes = [s for s in shots if s.get('speed', 1) > 1]
    if not routes:
        return ''
    if len(routes) == 1:
        s = routes[0]
        return f"行程 {s['speed']:g}× · {s['end']-s['at']:.1f} 秒 → {s['frames']/FPS:.1f} 秒"
    return f"{len(routes)} 段行程已加速 · 共 {sum(s['frames'] for s in routes)/FPS:.1f} 秒"


def timeline(tiles, style, pace='normal', *, allow_speed=True):
    if style not in STYLES:
        raise ValueError('请选择成片风格。')
    shots = []
    elapsed = 0
    for i, tile in enumerate(tiles):
        shot = dict(tile)
        lo, hi = tile['at'], tile['end']
        frames = round((hi-lo)*FPS)
        if frames <= 0:
            raise ValueError('片段太短，请重新调整。')
        if not tile['video']:
            edge = i in (0,len(tiles)-1)
            if style == 'memory':
                frames = 102 if edge else 75
            elif style == 'reel':
                # Land the next cut on a half-second beat after a protected line.
                burst = i > 0 and not tiles[i-1]['video']
                beats = 4 if edge else (2 if burst else 3)
                frames = beats*15 - ((elapsed+7)%15-7)
            elif shots and _can_bridge(shots[-1], shot):
                # Let the selected voice continue under a nearby photo.
                shots[-1]['cutaway'] = shot
                continue
            else:
                frames = 72 if edge else 48
            if pace!='normal':
                if style=='reel':
                    frames=max(20,frames+(-15 if pace=='quick' else 15))
                else:
                    frames=max(24,round(frames*(.68 if pace=='quick' else 1.3)))
        elif tile.get('whole'):
            # A journey is one complete shot in any style. Never trim it to a beat.
            if (allow_speed and tile.get('route') and not tile.get('custom')
                    and not tile.get('speech') and not tile.get('ambient')):
                target = {'quick': 6, 'normal': 9, 'calm': 12}[pace]
                rate = min(16., round((hi-lo)*2/target)/2)
                if rate > 1:
                    shot['speed'] = rate
                    frames = round((hi-lo)*FPS/rate)
        elif style == 'reel' and tile.get('compressible'):
            beat = {'quick':90,'normal':120,'calm':165}[pace]
            if tile.get('weight'):
                beat += 30
            if frames>beat+15:
                frames = beat - ((elapsed+7)%15-7)
                trim_moment(shot,frames)
        shot.update(frames=frames, offset=elapsed)
        shots.append(shot)
        elapsed += frames
    return shots


def _can_bridge(clip, photo):
    if (not clip['video'] or not clip.get('speech') or clip.get('custom') or 'cutaway' in clip
            or clip['frames'] < 6*FPS or clip.get('moment',clip['end']) > clip['end']-2
            or not clip.get('_event') or clip['_event'] != photo.get('_event')):
        return False
    if any(t['source']=='文件修改时间' or not t['time'] for t in (clip,photo)):
        return False
    return abs((photo['_sort']-clip['_sort']).total_seconds()) <= 90


def _font(family, size):
    from PIL import ImageFont
    options = (['simsun.ttc','msyh.ttc'],['msyhbd.ttc','msyh.ttc'],['simkai.ttf','msyh.ttc'])
    names = options[family] if sys.platform=='win32' else ['NotoSansCJK-Bold.ttc' if family==1 else 'NotoSerifCJK-Regular.ttc','NotoSansCJK-Regular.ttc','DejaVuSans.ttf']
    for name in names:
        try:
            return ImageFont.truetype(name,size)
        except OSError:
            pass
    raise RuntimeError('无法读取本机片名字体。')


def cover(folder, style, title, stamp):
    """Transparent moving-picture titles. No extra frozen frame or silent opening."""
    image = folder/'title.png'
    stamp = stamp.replace('-','.')
    if sys.platform=='darwin':
        media._run(['/usr/bin/swift',os.fspath(highlights.HERE/'movie_cover.swift'),
                    style,os.fspath(image),stamp,title],120)
        return image
    from PIL import Image, ImageDraw, ImageFilter
    idx = STYLES.index(style)
    layer = Image.new('RGBA',(W,H))
    d = ImageDraw.Draw(layer)
    limit = (1560,1240,1370)[idx]
    size = (114,100,86)[idx]
    while size > 53 and _font(idx,size).getlength(title)>limit:
        size -= 4
    ft = _font(idx,size)
    if ft.getlength(title)>limit:
        title = title[:64]
        while ft.getlength(title+'…')>limit:
            title=title[:-1]
        title+='…'
    date = _font(1 if style=='reel' else 0,35)
    if style == 'reel':
        w = int(ft.getlength(title))+82
        if stamp:
            d.rectangle((121,653,165+int(date.getlength(stamp)),719),fill='#142f28')
            d.text((142,684),stamp,font=date,anchor='lm',fill='white')
        d.polygon([(121,720),(121+w,720),(96+w,874),(96,874)],fill='#ffe339')
        d.polygon([(136+w,720),(151+w,720),(126+w,874),(111+w,874)],fill='#ffe339')
        d.text((148,791),title,font=ft,anchor='lm',fill='#102b25',stroke_width=1)
    elif style == 'memory':
        d.text((960,508),title,font=ft,anchor='mm',fill='#fff7e0',stroke_width=1)
        if stamp:
            d.text((960,627),stamp,font=date,anchor='mm',fill='#fff7e0')
            margin = int(date.getlength(stamp)/2)+34
            for x in [960-margin-85,960+margin]:
                d.line((x,629,x+85,629),fill='#fff7e0',width=2)
    else:
        d.text((110,116),stamp,font=date,anchor='lm',fill='#fff7e0')
        d.text((105,201),title,font=ft,anchor='lm',fill='white',stroke_width=1)
        d.line([(113+k,267-round(9*math.sin(k/148))) for k in range(min(460,round(ft.getlength(title))))],fill='#ffe98f',width=6)
    mount = Image.new('RGBA',layer.size,(8,22,18,0))
    if style != 'reel':
        alpha = Image.new('L',layer.size)
        x,y,r,b = layer.getbbox()
        ImageDraw.Draw(alpha).ellipse((x-250,y-158,r+250,b+158),fill=112)
        mount.putalpha(alpha.filter(ImageFilter.GaussianBlur(122)))
    shadow=Image.new('RGBA',layer.size,(0,10,8,0))
    shadow.putalpha(layer.getchannel('A').filter(ImageFilter.GaussianBlur(5)))
    mount.alpha_composite(shadow,(2,4))
    mount.alpha_composite(layer)
    mount.save(image)
    return image


def soundtrack(style, total, score, music='default'):
    """Keep speech in front. Key the music compressor with the original stereo bus."""
    voice = ('[0:a:0]aresample=48000,apad,atrim=duration=%.6f,'
             'acompressor=threshold=0.17:ratio=2:attack=9:release=120:makeup=1.28') % total
    limiter = 'alimiter=limit=.84:level=false:latency=true,apad,atrim=duration=%.6f[mix]' % total
    if style=='diary' or music=='off':
        return [],voice+','+limiter
    import movie_score
    movie_score.compose(style,score)
    vol = (.80 if style=='memory' else .62)*(.36 if music=='soft' else 1.)
    tail = min(total*.28,1.5 if style=='memory' else .55)
    fade = min(.15,total*.12)
    args = ['-stream_loop','-1','-i',os.fspath(score)]
    graph = (voice+',asplit=2[main][key];'
             f'[1:a:0]aresample=48000,atrim=duration={total:.6f},volume={vol},'
             f'afade=t=in:d={fade:.6f},afade=t=out:st={total-tail:.6f}:d={tail:.6f}[music];'
             '[music][key]sidechaincompress=threshold=.029:ratio=3:attack=12:release=395[bed];'
             '[main][bed]amix=inputs=2:duration=first:normalize=0,'+limiter)
    return args,graph
