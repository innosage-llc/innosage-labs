"""Entirely synthetic public-page shapes and a mock Responses transport."""
from datetime import datetime
from html import escape
import json
from pathlib import Path
import tempfile

from decisions import Adapter, BJ, compact, route
from engine import Ledger, check_config, initial, locked, prepare, row, settle, take
from native_review import Native
from sources import Post, Stop

START = int(datetime(2031, 3, 4, 0, 0, tzinfo=BJ).timestamp())


def config():
    cfg = json.loads(Path(__file__).with_name("config.example.json").read_text())
    return check_config(dict(cfg, allow_api=True, allow_selection=True, native_review_model="astra_low"))


def post(author, text, seconds):
    return Post(author, str((((START + seconds) * 1000 - 1288834974657) << 22) + 19), text)


def item(p, flag=""):
    url = f"/{p.author}/status/{p.id}#m"
    return (f'<div class="timeline-item {flag}"><a class="tweet-link" href="{url}"></a>'
            f'<div class="tweet-header"><a class="username" href="/{p.author}">@{p.author}</a>'
            f'<span class="tweet-date"><a href="{url}">time</a></span></div>'
            f'<div class="tweet-content">{escape(p.text)}</div>'
            '<div class="quote"><div class="tweet-content">Unrelated reset</div></div></div>')


def timeline(h, body, cursor=None):
    more = (f'<div class="show-more"><a href="/{h}/with_replies?cursor={cursor}">more</a></div>'
            if cursor else '<div class="timeline-end"></div>')
    return (f'<html><li class="tab-item active"><a href="/{h}/with_replies">feed</a></li>'
            f'<div class="timeline">{body}<div class="timeline-item more-replies-thread"></div>'
            f'{more}</div></html>')


def embed(p):
    return {"url": p.link, "author_url": "https://x.com/" + p.author,
            "html": ('<blockquote class="twitter-tweet"><p>' + escape(p.text)
                     + f'</p><a href="{p.link}">time</a></blockquote>')}


def article(r):
    return (f'<article data-testid="tweet" data-tweet-id="{r.id}">'
            f'<a href="/{r.author}/status/{r.id}"><time>time</time></a>'
            f'<p class="whitespace-pre-wrap">{escape(r.text)}</p></article>')


class Fixture:
    def __init__(self):
        self.posts = {"demo_alpha": [post("demo_alpha", "Studio colors", -90)],
                      "demo_beta": [post("demo_beta", "Canvas update", -200)]}
        self.reads = []
        self.replies = [post("reader_a", "Does this include teams?", 2230),
                        post("reader_b", "My first job took an hour.", 2240)]

    def timeline(self, handle, cursor):
        self.reads.append(("timeline", handle, cursor))
        return timeline(handle, "".join(item(p) for p in self.posts[handle]))

    def embed(self, p):
        self.reads.append(("x", p.id))
        if not p.text:
            p = next(r for r in self.posts[p.author] if r.id == p.id)
        return embed(p)

    def viewer(self, p):
        self.root = p
        return (f'<html><div data-testid="main-post"><a href="{p.link}"></a>'
                f'<p class="whitespace-pre-wrap">{escape(p.text)}</p></div>'
                + "".join(article(r) for r in self.replies) + "</html>")

    def fx(self, r):
        return {"code": 200, "tweet": {"author": {"screen_name": r.author}, "id": r.id,
                                       "text": r.text, "replying_to_status": self.root.id,
                                       "replying_to": self.root.author}}


def estimate(s):
    return (len(s.encode()) + 3) // 4


class Mock:
    def __init__(self, kind="rollout"):
        self.packets = []
        self.kind = kind

    def __call__(self, path, data):
        n = estimate(data["instructions"] + data["input"])
        if path:
            return {"input_tokens": n}
        self.packets.append(data)
        obj = json.loads(data["input"])
        if "matches" in obj:
            answer = {"route": route(obj)}
            if obj["matches"]:
                answer["labels"] = ["signal"] * obj["matches"]
        else:
            answer = {"kind": self.kind, "pick": 0 if obj["direct"] else -1,
                      "zh": "也包括团队吗？", "why": "question"}
        text = compact(answer)
        return {"status": "completed", "model": data["model"],
                "usage": {"input_tokens": n, "input_tokens_details": {"cached_tokens": 0},
                          "output_tokens": estimate(text)},
                "output": [{"type": "message", "content": [{"type": "output_text", "text": text}]}]}


def demo_review(payload):
    packet = json.loads(payload.split(b"\n", 1)[1])
    answer = {"kind": "rollout", "pick": 0 if packet["direct"] else -1,
              "zh": "也包括团队吗？", "why": "question"}
    # Illustrative usage held constant, based on one synthetic CLI test.
    return compact(answer), (10187, 0, 27)


def demo(native=False):
    c, api = config(), Fixture()
    if native:
        c.update(allow_api=False, allow_native_review=True)
    print("离线演示 · 全部为合成数据和模拟调用 · 不发送消息")
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        with locked(folder, True) as (state, save):
            state.update(initial(c, START))
            save()
        for i in range(6 if native else 5):
            if i == 2:
                api.posts["demo_alpha"].insert(0, post("demo_alpha", "New theme", 1500))
            if i == 3:
                api.posts["demo_alpha"].insert(0, post("demo_alpha", "Quota reset is live", 2200))
            if i == 4:
                c["per_check"]["input"] = 1
            if i == 5:
                api.posts["demo_beta"].insert(0, post("demo_beta", "Quota reset soon?", 4200))
                api.replies = [post("reader_c", "Any details yet?", 4300)]
            now = START + i * 900
            with locked(folder) as (state, save):
                ledger = Ledger(c, state, save, now)
                try:
                    model = Native(ledger, demo_review) if native else Adapter(ledger, Mock())
                    result = prepare(c, state, save, now, api, model, native=native)
                except Stop as err:
                    if i != 4 or err.reason != "budget_exhausted":
                        raise
                    print("budget_exhausted · 不发送，不移动检查点")
                    continue
                message = take(state, save, now, c)
                print(result["status"], "· 模拟令牌预留", compact(row(state, now)["spent"]))
                print(message)
                # The mock receiver accepts this output. Real checks never auto-ack.
                settle(state, save, state["pending"]["key"], True)
    return 0
