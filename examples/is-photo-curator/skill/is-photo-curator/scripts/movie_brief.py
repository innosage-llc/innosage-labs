"""Local edit requests. Route only the checked tiles through deterministic timing rules."""
import re
import unicodedata

import movie_styles

FPS = movie_styles.FPS
MAX_LENGTH = 200
TOPICS = {
    '笑脸': r'笑脸|笑容|微笑|大笑|咧嘴笑|笑起来|笑着|笑声|笑得|开怀|smil(?:e|ing)',
    '跳水': r'跳水|入水|起跳|跳进水|跳下水|跃入水|diving',
    '游泳': r'游泳|泳池|泳帽|泳镜|泳圈|划水|蛙泳|自由泳|swim',
    '互动': r'互动|对视|击掌|相拥|牵手|拥抱|打闹|一起玩|对话|追逐|打水仗|相视',
    '搞笑': r'搞笑|好笑|滑稽|逗趣|捣蛋|鬼脸|出糗|调皮|幽默|funny',
    '对白': r'对白|对话|说话|聊天|童言童语|台词|dialogue',
    '环境声': r'环境声|氛围声|雨声|海浪声|ambient',
    '风景': r'风景|景色|山景|夕阳|日落|海景|风光|远景|全景|scenery',
    '孩子': r'孩子|儿童|小朋友|宝宝|小孩|男孩|女孩|kids?',
    '合影': r'合照|合影|全家福',
    '运动': r'运动|练球|球场|投篮|打球|跑步|跳绳',
}
NUMBER = r'\d+(?:\.\d+)?|[零一二两三四五六七八九十百]+'
UNITS = r'分钟|分(?!钟)|秒钟?|minutes?\b|mins?\b|seconds?\b|secs?\b|s\b'


def clean(text):
    if not isinstance(text, str) or len(text)>MAX_LENGTH or any(ord(c)<32 for c in text):
        raise ValueError('请用一句话描述，最多 200 字。')
    return text.strip()


def number(value):
    if value.isascii():
        return float(value)
    n = 0
    for mark, factor in [('百',100),('十',10)]:
        if mark in value:
            part,value=value.split(mark,1)
            n += number(part or '一') * factor
    digits='零一二三四五六七八九'
    return n+int(''.join(str(digits.index(c)) for c in value.replace('两','二')) or '0')


def wants_original_speed(text):
    return bool(re.search(r'原速|正常速度|(?:不|别|不要|不用|取消|不需要|禁止)(?:自动)?加速|normal speed|no speedup',text.lower()))


def parse(text):
    text=unicodedata.normalize('NFKC',clean(text))
    notes=[]
    title=''
    match=re.search(r'(?:标题|片名|题目)(?:用|叫|写|是|改为|设为|为|:|\s)*[《「“"]?([^，。！；,;》」”"]{1,40})',text)
    if match:
        title=match[1].strip()
        text=text[:match.start()]+text[match.end():]
        notes.append('片名《'+title+'》')
    text=text.lower()
    text=re.sub(r'('+NUMBER+r')\s*分(?:钟)?半(?:钟)?',r'\1分30秒',text)
    text=text.replace('半分钟','30秒')
    durations=re.findall(r'('+NUMBER+r')\s*('+UNITS+r')',text)
    seconds=0
    if durations:
        scales=[60 if unit.startswith(('分','m')) else 1 for _,unit in durations]
        if len(scales)>1 and scales!=[60,1]:
            raise ValueError('请只写一个总时长，例如 1 分 30 秒以内。')
        seconds=int(sum(number(d[0])*factor for d,factor in zip(durations,scales)))
        if not 1<=seconds<=3600:
            raise ValueError('请把目标时长设在 1 秒至 60 分钟之间。')
        notes.append(f'不超过 {seconds} 秒')
    pace='normal'
    if re.search(r'(?:不要|别|不宜|不想)(?:太|这么|那么)?快',text):
        pace='calm'
        notes.append('放缓节奏')
    elif re.search(r'快一点|快一些|轻快|快节奏|节奏[稍更偏要]*快|快剪|快切|紧凑|明快|动感|fast|upbeat',text):
        pace='quick'
        notes.append('加快节奏')
    elif re.search(r'慢一点|慢一些|慢节奏|节奏[稍更偏要]*慢|舒缓|温柔|温馨|慢放照片|缓慢|slow|gentle',text):
        pace='calm'
        notes.append('放缓节奏')
    music='default'
    if re.search(r'(?:不要|不用|去掉|关闭|无|不加|别加|取消|不放|别放|不要加|不需要)(?:背景)?(?:配乐|音乐|bgm)|(?:只|仅)(?:保留|留|要)(?:现场声|原声)|no music',text):
        music='off'
        notes.append('关闭配乐')
    elif re.search(r'配乐.{0,4}(?:小|轻点|弱|低)|音乐.{0,4}(?:小|轻点|弱|低)|弱化配乐|突出原声|原声为主',text):
        music='soft'
        notes.append('降低配乐')
    topics=[]
    for name,pattern in TOPICS.items():
        match=re.search(pattern,text)
        if not match:
            continue
        before=re.split('[,。;！!]',text[:match.start()])[-1]
        if re.search(r'不要|去掉|排除|别放|不放|不保留|删掉',before):
            mode='exclude'
        elif re.search(r'只(?:保留|用|看|留|要|剪|选|放)|仅(?:保留|用|留|选)|only',before) or re.match(r'(?:的)?集锦',text[match.end():]):
            mode='only'
        else:
            mode='prefer'
        topics.append((name,mode))
        notes.append({'only':'只选','exclude':'排除','prefer':'优先'}[mode]+name)
    original_speed = wants_original_speed(text)
    if original_speed:
        notes.append('保留原速')
    return dict(title=title, seconds=seconds, pace=pace, music=music, topics=topics, notes=notes,
                original_speed=original_speed)


def _matches(tile, name):
    if (name=='对白' and tile.get('speech')) or (name=='环境声' and tile.get('ambient')):
        return True
    # Use the excerpt's own evidence, not a shared event title.
    parts=[tile.get('reason') or '',*(tile.get('tags') or [])]
    if tile.get('label') and tile.get('label')!=tile.get('name'):
        parts.append(tile.get('label',''))
    return bool(re.search(TOPICS[name],' '.join(parts),re.I))


def _select(tiles, opts):
    if 'order' in opts:
        return [dict(tiles[i-1], weight=0) for i in opts['order']]
    strict=[name for name,op in opts['topics'] if op=='only']
    out=[]
    for tile in tiles:
        hits={name for name,_ in opts['topics'] if _matches(tile,name)}
        if any(op=='exclude' and name in hits for name,op in opts['topics']):
            continue
        if strict and not any(name in hits for name in strict):
            continue
        weight=sum(name in hits for name,op in opts['topics'] if op=='prefer')
        out.append(dict(tile, weight=weight))
    if not out:
        raise ValueError('勾选项中没有匹配的素材。可以换个关键词，或交给 ChatGPT 编排。')
    return out


def _fit(shots, limit, style):
    """Respect the ceiling. Shorten stills first and omit whole shots only as needed."""
    budget=limit*FPS
    if not limit or sum(s['frames'] for s in shots)<=budget:
        return shots
    # A protected excerpt may be omitted in full but never split to meet the limit.
    def minimum(s):
        if not s['video']:
            return min(s['frames'],30)
        if style=='reel' and s.get('compressible'):
            return min(s['frames'],75)
        return s['frames']
    def priority(i):
        s=shots[i]
        return (s['weight'],bool(s.get('custom')),bool(s.get('speech') or s.get('ambient')),
                bool(s['video']),i in (0,len(shots)-1),-i)
    chosen=set()
    left=budget
    for i in sorted(range(len(shots)),key=priority,reverse=True):
        need=minimum(shots[i])
        if need<=left:
            chosen.add(i)
            left-=need
    if not chosen:
        raise ValueError('时长不足以容纳完整区间，请延长时间或换一组素材。')
    output=[s for i,s in enumerate(shots) if i in chosen]
    extra=sum(s['frames']-minimum(s) for s in output)
    for s in output:
        room=s['frames']-minimum(s)
        add=round(min(1,left/extra)*room) if extra else 0
        left-=add
        extra-=room
        count=minimum(s)+add
        if s['video'] and count<s['frames']:
            movie_styles.trim_moment(s,count)
        s['frames']=count
    return output


def plan(tiles,style,opts):
    chosen=_select(tiles,opts)
    shots=movie_styles.timeline(chosen,style,pace=opts['pace'],allow_speed=not opts.get('original_speed'))
    # Without a time limit, emphasize requested subjects by giving them a longer hold.
    if any(s.get('weight') for s in shots):
        for shot in shots:
            if not shot['video']:
                shot['frames']+=15 if shot['weight'] else -min(9,shot['frames']//5)
    shots=_fit(shots,opts['seconds'],style)
    selected=[]
    total=0
    for shot in shots:
        shot['offset']=total
        total+=shot['frames']
        selected.append(shot)
        if 'cutaway' in shot:
            selected.append(shot['cutaway'])
    notes=list(opts['notes'])
    if opts.get('topics') and any(mode=='prefer' for _,mode in opts['topics']):
        matches=sum(bool(t.get('weight')) for t in selected)
        notes.append('优先项命中 '+str(matches)+' 项' if matches else '未匹配到优先主题')
    audio=any(s['video'] and s.get('has_audio') is not False for s in shots)
    title=opts['title'] or (selected[0]['_event_title'] if len({t['_event'] for t in selected})==1 else 'VLOG')
    return shots,dict(count=len(selected),seconds=total/FPS,notes=notes,title=title,
                      cover=shots[0]['pick_key'],audio=audio,speed_note=movie_styles.speed_note(shots),
                      music='off' if style=='diary' else opts['music'])
