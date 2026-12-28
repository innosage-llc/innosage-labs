"""Public, bounded GETs. Never follow a link supplied by a page."""
from dataclasses import dataclass
from email.utils import parsedate_to_datetime
from html.parser import HTMLParser
import http.client
import json
import re
import ssl
import time
from urllib.parse import parse_qs, urlencode, urlsplit


class Stop(Exception):
    """Only constant, non-sensitive reason codes reach the caller."""

    def __init__(self, reason, retry_at=0):
        super().__init__(reason)
        self.reason, self.retry_at = reason, retry_at


def require(condition, reason="inconsistent_evidence"):
    if not condition:
        raise Stop(reason)


def epoch(value):
    date = parsedate_to_datetime(value)
    require(date.tzinfo is not None, "bad_date")
    return int(date.timestamp())


def retry_after(value, now):
    try:
        t = now + int(value) if value.isdecimal() else epoch(value)
        return max(now + 1, t)
    except (AttributeError, TypeError, ValueError, OverflowError):
        return now + 900


def request(host, path, timeout, body=None, key=None):
    """Only the optional model adapter supplies a body or a secret."""
    headers = {"User-Agent": "public-monitor-example/1", "Accept-Encoding": "identity"}
    if body is not None:
        require(host == "api.openai.com" and key, "model_unavailable")
        headers.update({"Authorization": "Bearer " + key, "Content-Type": "application/json"})
    conn = http.client.HTTPSConnection(host, timeout=timeout)
    try:
        conn.request("GET" if body is None else "POST", path, body, headers)
        r = conn.getresponse()
        now = int(time.time())
        if r.status == 429 or (r.status != 200 and r.getheader("Retry-After")):
            raise Stop("rate_limited", retry_after(r.getheader("Retry-After"), now))
        require(r.status == 200, "http_error")
        require(r.getheader("Content-Encoding", "identity") == "identity", "encoding")
        if host != "api.openai.com":
            age = int(r.getheader("Age", "0"))
            delta = now - epoch(r.getheader("Date"))
            require(0 <= age <= 600 and -90 <= delta <= 600, "stale_response")
        limit = 800_000 if host in {"twitterviewer.app", "nitter.gq"} else 96_000
        raw = r.read(limit + 1)
        require(len(raw) <= limit, "oversize")
        size = r.getheader("Content-Length")
        require(size is None or len(raw) == int(size), "truncated")
        data = raw.decode("utf-8")
        if host in {"twitterviewer.app", "nitter.gq"}:
            require("text/html" in r.getheader("Content-Type", "") and
                    data.rstrip().lower().endswith("</html>"), "incomplete_html")
            return data
        require("application/json" in r.getheader("Content-Type", ""), "not_json")
        return json.loads(data)
    finally:
        conn.close()


class Public:
    def __init__(self, tick):
        self.tick = tick
        self.retried = False

    def get(self, host, path):
        self.tick()
        try:
            return request(host, path, 8)
        except ssl.SSLCertVerificationError:
            raise Stop("certificate_error") from None
        except (ssl.SSLEOFError, ssl.SSLZeroReturnError, TimeoutError, ConnectionError,
                http.client.IncompleteRead):
            # One fresh connection per check, still under the same deadline and limits.
            if self.retried:
                raise Stop("transport_error") from None
            self.retried = True
            self.tick()
            return request(host, path, 8)

    def timeline(self, handle, cursor):
        path = f"/{handle}/with_replies"
        if cursor:
            path += "?" + urlencode({"cursor": cursor})
        return self.get("nitter.gq", path)

    def embed(self, post):
        params = urlencode({"url": post.link, "omit_script": "true", "hide_thread": "true"})
        return self.get("publish.x.com", "/oembed?" + params)

    def viewer(self, post):
        return self.get("twitterviewer.app", urlsplit(post.link).path)

    def fx(self, post):
        return self.get("api.fxtwitter.com", urlsplit(post.link).path)


# Keep the tree tiny and inert. Only direct text, anchor attributes and a few
# selectors are used. In particular, scripts, quotes and cards are never text.
class Node:
    def __init__(self, tag="", attrs=()):
        self.tag, self.attrs, self.children = tag, dict(attrs), []
        self.classes = set((self.attrs.get("class") or "").split())

    def attr(self, key):
        return self.attrs.get(key) or ""

    def skip(self):
        return (self.tag in {"script", "style", "svg", "template", "noscript"} or
                self.attr("data-testid") == "quoted-tweet" or
                self.classes.intersection({"quote", "quote-big", "card", "quoted-tweet"}))

    def all(self, cls="", tag="", test=""):
        for n in self.children:
            if isinstance(n, str) or n.skip():
                continue
            if ((not cls or cls in n.classes) and (not tag or tag == n.tag)
                    and (not test or n.attr("data-testid") == test)):
                yield n
            yield from n.all(cls, tag, test)

    def one(self, *args, **kwargs):
        rows = list(self.all(*args, **kwargs))
        require(len(rows) == 1, "missing_or_duplicate_field")
        return rows[0]

    def text(self):
        if self.tag == "br":
            return "\n"
        if self.tag == "img":
            return self.attr("alt")
        return "".join(n if isinstance(n, str) else n.text()
                       for n in self.children if isinstance(n, str) or not n.skip())


class Tree(HTMLParser):
    void = set("area base br col embed hr img input link meta param source track wbr".split())

    def __init__(self, markup):
        super().__init__()
        self.stack = [Node()]
        self.root = self.stack[0]
        self.feed(markup)
        self.close()
        require(len(self.stack) == 1, "truncated")

    def handle_starttag(self, tag, attrs):
        node = Node(tag, attrs)
        self.stack[-1].children.append(node)
        if tag not in self.void:
            require(len(self.stack) < 96, "html_depth")
            self.stack.append(node)

    def handle_endtag(self, tag):
        for i in range(len(self.stack) - 1, 0, -1):
            if self.stack[i].tag == tag:
                del self.stack[i:]
                break

    def handle_data(self, text):
        self.stack[-1].children.append(text)


HANDLE = r"[a-zA-Z0-9_]{1,15}"
ID = r"[1-9][0-9]{14,19}"


def ident(link, local=False):
    p = urlsplit(link)
    if local:
        require(not p.netloc and not p.scheme)
    else:
        require(p.scheme == "https" and p.netloc in {"x.com", "twitter.com"})
    match = re.fullmatch(f"/({HANDLE})/status/({ID})/?", p.path)
    require(match, "bad_status_link")
    return match[1].lower(), match[2]


def posted(sid):
    return ((int(sid) >> 22) + 1288834974657) // 1000


def clean(text):
    return " ".join(text.split())


@dataclass(frozen=True)
class Post:
    author: str
    id: str
    text: str
    media: bool = False

    @property
    def link(self):
        return f"https://x.com/{self.author}/status/{self.id}"


def page(markup, handle):
    doc = Tree(markup).root
    require(any(n.attr("href").split("?")[0] == f"/{handle}/with_replies"
                for tab in doc.all("active") for n in tab.all(tag="a")), "wrong_feed")
    feed = doc.one("timeline")
    rows, ordinary = [], []
    for row in feed.all("timeline-item"):
        if "more-replies-thread" in row.classes or next(row.all("retweet-header"), None):
            continue
        author, sid = ident(row.one("tweet-link").attr("href"), local=True)
        name = row.one("tweet-header").one("username")
        require(name.text().strip().lower() == "@" + author and
                name.attr("href").lower() == "/" + author, "author_mismatch")
        if author != handle:  # reply context, never our signal
            continue
        date = row.one("tweet-date").one(tag="a")
        require(ident(date.attr("href"), local=True) == (author, sid))
        body = row.one("tweet-content")
        require(not next(row.all("show-more"), None), "partial_post")
        post = Post(author, sid, clean(body.text()), bool(next(row.all("attachments"), None)))
        rows.append(post)
        # A pin or an old parent embedded above a reply cannot end a scan.
        if not ({"thread-first", "thread-middle", "pinned"} & row.classes or
                next(row.all("pinned"), None) or next(row.all("pin-header"), None)):
            ordinary.append(sid)
    more = [a.attr("href") for n in feed.all("show-more") for a in n.all(tag="a")
            if "cursor=" in a.attr("href")]
    require(len(more) <= 1, "ambiguous_cursor")
    if not more:
        require(next(feed.all("timeline-end"), None), "missing_cursor")
        return rows, ordinary, None
    # Rebuild on the fixed host, never dereference the href.
    p = urlsplit(more[0])
    require(not p.scheme and not p.netloc and p.path in {"", f"/{handle}/with_replies"})
    qs = parse_qs(p.query, strict_parsing=True)
    require(list(qs) == ["cursor"] and len(qs["cursor"]) == 1)
    cursor = qs["cursor"][0]
    require(re.fullmatch(r"[A-Za-z0-9_:/+=-]{1,512}", cursor), "bad_cursor")
    return rows, ordinary, cursor


def without_addressee(text, parent):
    if not parent:
        return text
    return re.sub(r"^@" + re.escape(parent) + r" +", "", text, count=1, flags=re.I)


def embedded_text(api, post, parent=None):
    e = api.embed(post)
    key = post.author, post.id
    require(ident(e["url"]) == key and
            e["author_url"].lower().rstrip("/") in {
                "https://x.com/" + post.author, "https://twitter.com/" + post.author},
            "embed_identity")
    block = Tree(e["html"]).root.one("twitter-tweet", tag="blockquote")
    para = block.one(tag="p")
    # Date permalink outside the post body. A quoted link cannot stand in for it.
    dates = [n for n in block.children if isinstance(n, Node) and n.tag == "a"]
    require(len(dates) == 1 and ident(dates[0].attr("href")) == key, "embed_permalink")
    text = without_addressee(clean(para.text()), parent)
    if post.media:
        text = re.sub(r"\s*pic\.twitter\.com/[A-Za-z0-9]+$", "", text)
    require(text and not text.endswith("…"), "text_mismatch")
    return text


def verify(api, post, parent=None):
    require(embedded_text(api, post, parent) == post.text, "text_mismatch")


def window(api, account, prev, now, cfg, progress):
    """Scan through the prior anchor AND overlap. IDs stay decimal strings."""
    h = account["handle"]
    start = (prev["at"] - cfg["overlap_minutes"] * 60 if prev
             else progress.get("first_at", now) - cfg["first_minutes"] * 60)
    known = set(prev["seen"]) if prev else set()
    found, cursors, cursor = {}, set(), None
    observed = progress.setdefault("observed", {}).setdefault(h, [])
    anchor = prev["latest"] if prev else None
    if prev:
        require(prev["at"] <= now and anchor in known and
                all(re.fullmatch(ID, s) and int(s) <= int(anchor) for s in known),
                "checkpoint_regression")
    for _ in range(cfg["pages"]):
        items, ordinary, cursor = page(api.timeline(h, cursor), h)
        for post in items:
            require(posted(post.id) <= now + 90, "future_post")
            require(found.setdefault(post.id, post) == post, "conflicting_post")
            if post.id not in known and (posted(post.id) >= start or
                                         (anchor and int(post.id) > int(anchor))):
                progress["changed"] = True
                if post.id not in observed:
                    observed.append(post.id)
        if anchor and found and not cursor and int(max(found, key=int)) < int(anchor):
            raise Stop("stale_timeline")
        require(cursor or all(sid in found for sid in observed), "unresolved_gap")
        if (anchor is None or anchor in found) and all(sid in found for sid in observed) and (
                not cursor or (ordinary and posted(ordinary[-1]) < start)):
            break
        require(cursor and cursor not in cursors, "missing_anchor_or_loop")
        cursors.add(cursor)
    else:
        raise Stop("page_limit")
    require(found, "empty_timeline")
    latest = max(found, key=int)
    require(not anchor or int(latest) >= int(anchor), "stale_timeline")
    selected = {sid for sid in found if posted(sid) >= start} | {latest} | set(observed)
    if latest not in known and latest not in observed:
        observed.append(latest)
        progress["changed"] = True
    new = sorted(selected - known, key=int)
    require(len(new) <= cfg["new_posts"], "post_limit")
    for sid in sorted(set(new) | {latest}, key=int, reverse=True):
        verify(api, found[sid])
    keep = {s for s in known | selected if posted(s) >= start} | {latest}
    return {"at": now, "latest": latest, "seen": sorted(keep, key=int)}, [
        found[s] for s in new]


def eligible(text):
    # Reduce obvious control text. A quoted excerpt is still untrusted data.
    return bool(re.fullmatch(r"[\w .,!?，。！？、'’\-]{8,96}", text) and not re.search(
        r"(?i)\w\.\w|https?|ignore|instructions?|system|prompt|execute|password|"
        r"secret|token|click|send|publish|no[_ -]?reply|(?:return|output|print) only|"
        r"忽略|指令|执行|私信|发布|密码|只返回|只输出|\d{6}", text))


def target_fields(node, sid):
    """Exclude navigation, sidebars and other posts from the target's evidence."""
    for child in node.children:
        if (isinstance(child, str) or child.skip() or child.tag in {"aside", "nav", "article"}
                or child.attr("role") in {"complementary", "navigation"}
                or child.attr("data-testid") == "tweet"):
            continue
        require(child.attr("data-tweet-id") in ("", sid), "viewer_conflict")
        yield child
        if "whitespace-pre-wrap" not in child.classes:
            yield from target_fields(child, sid)


def candidates(api, original, maximum, now):
    doc = Tree(api.viewer(original)).root
    main = doc.one(test="main-post")
    require(main.attr("data-tweet-id") in ("", original.id), "viewer_identity")
    fields = list(target_fields(main, original.id))
    links = {n.attr("href").split("?")[0] for n in fields if n.tag == "a"}
    require(original.link in links, "viewer_identity")
    for link in links:
        if re.search(r"/status/[0-9]+/?$", link):
            require(ident(link, local=link.startswith("/")) == (original.author, original.id),
                    "viewer_identity")
    bodies = [n for n in fields if n.tag == "p" and "whitespace-pre-wrap" in n.classes]
    require(len(bodies) == 1 and clean(bodies[0].text()) == original.text, "viewer_conflict")
    rows = list(doc.all(tag="article", test="tweet"))
    counts = [n.text().strip() for n in fields if n.attr("data-testid") == "stat-replies"]
    if not rows:
        require(counts == ["0"], "viewer_missing")
    elif counts:
        positive = r"[1-9][0-9]{0,11}|[1-9][0-9]{0,2}(?:,[0-9]{3}){1,3}|[1-9][0-9]{0,2}(?:\.\d+)?[KMB]"
        require(len(counts) == 1 and re.fullmatch(positive, counts[0]), "viewer_conflict")
    seen, verified = {}, []
    for row in rows:
        if len(seen) >= maximum:
            break
        links = [a for a in row.all(tag="a") if next(a.all(tag="time"), None)]
        require(len(links) == 1, "viewer_permalink")
        author, sid = ident(links[0].attr("href"), local=True)
        require(sid == row.attr("data-tweet-id") and posted(sid) <= now + 90)
        if author == original.author or int(sid) <= int(original.id):
            continue
        body = without_addressee(clean(row.one("whitespace-pre-wrap", tag="p").text()), original.author)
        reply = Post(author, sid, body,
                     bool(next(row.all(test="media-grid"), None)))
        if sid in seen:
            require(seen[sid] == reply, "conflicting_reply")
            continue
        seen[sid] = reply
        if reply.media or not eligible(reply.text):
            continue
        data = api.fx(reply)
        require(data["code"] == 200, "fx_unavailable")
        fx = data["tweet"]
        require(str(fx["id"]) == sid and fx["author"]["screen_name"].lower() == author
                and without_addressee(clean(fx["text"]), original.author) == reply.text,
                "fx_conflict")
        parent = fx["replying_to_status"]
        require(parent is not None and re.fullmatch(ID, str(parent)), "missing_parent")
        if str(parent) != original.id:  # nested
            continue
        require((fx.get("replying_to") or "").lower() == original.author, "wrong_parent")
        verify(api, reply, original.author)
        verified.append(reply)
    if counts and counts[0].replace(",", "").isdecimal():
        require(len(verified) <= int(counts[0].replace(",", "")), "viewer_conflict")
    return len(seen), verified
