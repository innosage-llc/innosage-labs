"""Ephemeral, explicit handoff to the current conversation. No background AI service."""
import json
from pathlib import Path
import re
import secrets
import threading
import time

_PENDING = {}
_LOCK = threading.Lock()
LIFETIME = 1800


def _purge():
    for code in list(_PENDING):
        if _PENDING[code]['until'] < time.monotonic():
            del _PENDING[code]


def request(tiles, by_event, text):
    if not text:
        raise ValueError('请先写下想要的效果。')
    # Elide identifiers and source locations. Only selected annotations can be requested.
    rows = []
    for n,t in enumerate(tiles,1):
        stem=Path(t.get('name','')).stem
        label=t.get('label') or ''
        event=t['_event_title']
        row=dict(n=n, type='clip' if t['video'] else 'photo',
                 event='' if event==stem else event[:60], label='' if label==stem else label[:60],
                 reason=(t.get('reason') or '')[:200],tags=(t.get('tags') or [])[:10])
        if t['video']:
            if t.get('whole'):
                row.update(whole=True,route=t.get('route',False))
            row.update(seconds=round(t['end']-t['at'],2),speech=t.get('speech',False),
                       ambient=t.get('ambient',False),custom=t.get('custom',False))
        rows.append(row)
    with _LOCK:
        _purge()
        if len(_PENDING)>=8:
            raise RuntimeError('请先关闭其他编排窗口。')
        ticket = secrets.token_hex(6)
        _PENDING[ticket]=dict(keys=[t['pick_key'] for t in tiles],by_event=by_event,
                              text=text,rows=rows,plan=None,until=time.monotonic()+LIFETIME)
    return dict(ticket=ticket)


def _validate(plan, size):
    if not isinstance(plan,dict) or set(plan) != {'order','title','summary','seconds','pace','music'}:
        raise ValueError('请提供顺序、片名、编排说明、目标时长、节奏及配乐。')
    order=plan['order']
    if (not isinstance(order,list) or not order or len(order)>size or
            any(type(n) is not int or not 1<=n<=size for n in order) or len(set(order))!=len(order)):
        raise ValueError('只能使用本次勾选的素材编号，每项最多一次。')
    if (plan['pace'] not in ('normal','quick','calm') or plan['music'] not in ('default','off','soft')
            or type(plan['seconds']) is not int or not 0<=plan['seconds']<=3600):
        raise ValueError('节奏、配乐或时长无效。')
    for k,limit in [('title',40),('summary',150)]:
        s=plan[k]
        if not isinstance(s,str) or not s.strip() or len(s)>limit or any(ord(c)<32 for c in s):
            raise ValueError('请检查片名和编排说明。')
    return plan


def handle(payload):
    code=payload.get('ticket')
    action=payload.get('assist')
    if not isinstance(code,str) or not re.fullmatch('[a-f0-9]{12}',code):
        raise ValueError('无效的编排码。')
    with _LOCK:
        _purge()
        item=_PENDING.get(code)
        if action=='cancel':
            _PENDING.pop(code,None)
            return dict(closed=True)
        if not item:
            raise ValueError('编排请求已过期或关闭，请重新发起。')
        if action=='read':
            start=payload.get('start',1)
            if type(start) is not int or not 1<=start<=len(item['rows']):
                raise ValueError('起始编号不正确。')
            return dict(brief=item['text'],total=len(item['rows']),items=item['rows'][start-1:start+39])
        if action=='apply':
            if item['plan']:
                raise ValueError('本次编排已完成。')
            item['plan']=_validate(payload.get('plan'),len(item['rows']))
        elif action!='status':
            raise ValueError('不支持该操作。')
        return dict(ready=bool(item['plan']),summary=(item['plan'] or {}).get('summary',''))


def resolve(ticket,tiles,by_event,brief):
    with _LOCK:
        _purge()
        item=_PENDING.get(ticket)
        if (not item or not item['plan'] or item['by_event']!=by_event or item['text']!=brief
                or [t['pick_key'] for t in tiles]!=item['keys']):
            raise ValueError('编排已失效或选材有变化，请重新发起。')
        p=item['plan']
        notes=['ChatGPT 编排',p['summary']]
        if p['seconds']:
            notes.append('不超过 '+str(p['seconds'])+' 秒')
        if p['music']!='default':
            notes.append('关闭配乐' if p['music']=='off' else '降低配乐')
        return dict(p,notes=notes)


def main():
    # Invoke from the deployed desk. The raw service URL and token stay on the device.
    import argparse
    import http.client
    import sys
    from urllib.parse import urlsplit
    parser=argparse.ArgumentParser()
    parser.add_argument('command',choices=('read','apply'))
    parser.add_argument('ticket')
    parser.add_argument('--start',type=int,default=1)
    args=parser.parse_args()
    from platform_io import workspace_root
    home=Path(__file__).resolve().parent
    url=urlsplit((home/'service.url').read_text('ascii').strip())
    if (url.scheme!='http' or url.hostname!='127.0.0.1' or not url.port
            or not re.fullmatch(r'/[A-Za-z0-9_-]+/',url.path)):
        raise ValueError('先打开本机选片台。')
    conn=http.client.HTTPConnection('127.0.0.1',url.port,timeout=8)
    conn.request('GET',url.path+'health')
    if json.load(conn.getresponse()).get('workspace')!=str(workspace_root(home)):
        raise ValueError('请检查选片台所在文件夹。')
    body=dict(assist=args.command,ticket=args.ticket)
    if args.command=='read':
        body['start']=args.start
    else:
        body['plan']=json.loads(sys.stdin.buffer.read(1024*1024).decode('utf-8-sig'))
    conn.request('POST',url.path+'event-movie',json.dumps(body),headers={
        'Origin':f'http://127.0.0.1:{url.port}','Content-Type':'application/json'})
    r=conn.getresponse()
    print(json.dumps(json.load(r),ensure_ascii=False))
    if r.status!=200:
        raise SystemExit(1)


if __name__=='__main__':
    main()
