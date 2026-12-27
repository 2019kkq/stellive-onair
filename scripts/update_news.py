#!/usr/bin/env python3
"""스텔라이브 뉴스를 한 타임라인으로 모아 data/news.json 에 쓴다.

소스
  1. 공식 뉴스  https://stellive.me/news  (공지·이벤트·굿즈·음악·콘텐츠)
  2. 네이버 카페 공지사항  menuid=130
  3. 공식 유튜브 채널(스텔라이브)의 새 영상 중 [스텔라 핫클립] 같은 일상 클립을 뺀 소식
     + 멤버 14명 채널의 커버곡(쇼츠 제외)

방송 예고·휴방 같은 일상 글은 넣지 않고, 컴백·콘서트·굿즈·공지·커버곡·이벤트처럼
"소식" 성격만 남긴다. 최근 30일 안의 것만, 최신순으로 최대 60건.

같은 소식이 공식 뉴스·카페 공지·유튜브에 나뉘어 올라오면(제목이 같거나 비슷하거나,
가까운 시각에 같은 핵심 낱말을 씀) 카드 하나로 묶어 sources·links 에 출처를 모두 남긴다.

소스를 한 번이라도 읽으면 그 소스 항목은 이번에 읽은 목록으로 통째로 바꾼다.
원본에서 글이 내려가거나 삭제되면 다음 갱신부터 news.json 에서도 사라지고,
묶인 카드에서는 그 출처만 빠진다(모든 출처가 사라지면 카드도 사라진다).
오류·차단으로 그 소스를 못 읽었을 때만 저장해 둔 목록을 유지한다.

Vercel 배포에서는 api/news.js 가 같은 일을 실시간으로 하며(CDN 60초 캐시),
두 결과의 구조는 같다(index.html 이 어느 쪽을 받아도 같은 코드로 그린다).
GitHub Actions 워크플로는 update_daily.py 가 이 스크립트를 함께 실행한다.
"""
import html as html_lib
import json
import os
import re
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

KST = timezone(timedelta(hours=9))
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")

CAFE_ID = 29424353
NEWS_LIST = "https://stellive.me/news"
NEWS_DETAIL = "https://stellive.me/news/%s"
CAFE_LIST = ("https://apis.naver.com/cafe-web/cafe2/ArticleListV2dot1.json"
             "?search.clubid=%d&search.menuid=130&search.boardtype=L&search.page=%%d" % CAFE_ID)
CAFE_ARTICLE = "https://cafe.naver.com/ArticleRead.nhn?clubid=%d&articleid=%%s" % CAFE_ID
FEED = "https://www.youtube.com/feeds/videos.xml?channel_id=%s"
OFFICIAL = {"slug": "official", "name": "스텔라이브", "channelId": "UC2b4WRE5BZ6SIUWBeJU8rwg"}

WINDOW_DAYS = 30     # 이 기간 안에 올라온 소식만
MAX_ITEMS = 60       # 최신순 최대 건수
KEEP_DAYS = 30       # 스냅샷에 남기는 기간
RECENT_DAYS = 2      # 목록에 날짜만 있는 공식 뉴스의 시각을 상세 페이지에서 확인할 기간
DETAIL_MAX = 4       # 시각 확인용 상세 요청 상한
CAFE_MAX_PAGES = 3   # 카페 공지 목록을 넘겨 보는 최대 쪽 수(한 쪽 20건)

NEWS_CATEGORY = {"GOODS": "굿즈", "MUSIC": "음악", "CONTENTS": "콘텐츠",
                 "EVENT": "이벤트", "OTHERS": "공지"}
# 공식 유튜브에서 소식이 아닌 일상 클립을 거른다.
YT_SKIP_RE = re.compile(r"핫클립|#shorts|쇼츠", re.I)
CHANNEL_TAG = re.compile(r"<[^>]+>")
SPACE_RE = re.compile(r"[ \t\u00a0\u200b]+")

TAG_CACHE = {}


def xml_text(raw):
    text = (raw or "")
    for src, dst in (("&lt;", "<"), ("&gt;", ">"), ("&quot;", '"'), ("&#39;", "'"),
                     ("&apos;", "'"), ("&amp;", "&")):
        text = text.replace(src, dst)
    return text.strip()


def tag(chunk, name):
    pattern = TAG_CACHE.get(name)
    if pattern is None:
        pattern = re.compile(r"<%s>([\s\S]*?)</%s>" % (name, name))
        TAG_CACHE[name] = pattern
    match = pattern.search(chunk)
    return match.group(1) if match else ""


def clean_title(raw):
    text = html_lib.unescape(CHANNEL_TAG.sub(" ", raw or ""))
    return SPACE_RE.sub(" ", text).strip()[:150]


def kst_iso(dt):
    return dt.astimezone(KST).isoformat(timespec="seconds")


def fetch_text(url, timeout=15, headers=None):
    merged = {
        "User-Agent": UA,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "ko-KR,ko;q=0.9",
    }
    if headers:
        merged.update(headers)
    req = urllib.request.Request(url, headers=merged)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", "replace")


# ---------------------------------------------------------------- 공식 뉴스
NEWS_BLOCK_SPLIT = re.compile(r'<div class="bh bh_item item[^"]*">')


def parse_news_list(page):
    """stellive.me/news 목록에서 (id, 분류, 제목, 날짜) 를 뽑는다. 날짜만 있고 시각은 없다."""
    items = []
    seen = set()
    for block in NEWS_BLOCK_SPLIT.split(page)[1:]:
        m_id = re.search(r'href="/news/(\d+)"', block)
        m_title = re.search(r'<a href="/news/\d+" class="title">\s*<span>([\s\S]*?)</span>', block)
        m_date = re.search(r'<span class="ff-nn">(\d{4})\.(\d{2})\.(\d{2})</span>', block)
        if not (m_id and m_title and m_date):
            continue
        aid = m_id.group(1)
        if aid in seen:
            continue
        seen.add(aid)
        cat = re.search(r'<div class="bh bh_category">[\s\S]*?<span>([^<]+)</span>', block)
        cat_text = html_lib.unescape(cat.group(1)).strip().upper() if cat else ""
        try:
            day = datetime(int(m_date.group(1)), int(m_date.group(2)), int(m_date.group(3)), tzinfo=KST)
        except ValueError:
            continue
        items.append({
            "id": "news:" + aid,
            "aid": aid,
            "source": "official",
            "category": NEWS_CATEGORY.get(cat_text, ""),
            "title": clean_title(m_title.group(1)),
            "start": kst_iso(day),
            "timeUnknown": True,
            "url": NEWS_DETAIL % aid,
        })
    items.sort(key=lambda row: row["start"], reverse=True)
    return items


DETAIL_TIME_RE = re.compile(
    r'<span class="detail_content">\s*(\d{4})\.(\d{2})\.(\d{2})\s+(\d{2}):(\d{2})\s*</span>')


def parse_news_detail_time(page):
    match = DETAIL_TIME_RE.search(page or "")
    if not match:
        return None
    try:
        return datetime(int(match.group(1)), int(match.group(2)), int(match.group(3)),
                        int(match.group(4)), int(match.group(5)), tzinfo=KST)
    except ValueError:
        return None


def collect_official(now):
    page = fetch_text(NEWS_LIST, timeout=15)
    items = parse_news_list(page)
    cutoff = now - timedelta(days=KEEP_DAYS)
    items = [it for it in items if datetime.fromisoformat(it["start"]) >= cutoff][:MAX_ITEMS]
    # 오늘·어제 올라온 글은 상세 페이지에서 게시 시각을 읽어 정확한 순서로 놓는다.
    recent = [it for it in items
              if datetime.fromisoformat(it["start"]) >= now - timedelta(days=RECENT_DAYS)][:DETAIL_MAX]

    def detail(item):
        try:
            when = parse_news_detail_time(fetch_text(NEWS_DETAIL % item["aid"], timeout=10))
        except Exception as exc:  # noqa: BLE001
            print("warn: 공식 뉴스 %s 시각을 읽지 못했습니다 — %s" % (item["aid"], exc))
            return
        if when is not None:
            item["start"] = kst_iso(when)
            item.pop("timeUnknown", None)

    if recent:
        with ThreadPoolExecutor(max_workers=min(4, len(recent))) as pool:
            list(pool.map(detail, recent))
    for item in items:
        item.pop("aid", None)
    items.sort(key=lambda row: row["start"], reverse=True)
    return items


# ---------------------------------------------------------------- 카페 공지
def collect_cafe(now):
    """로그인 없이 읽히는 공개 공지사항(menuid=130)만 읽는다.

    한 쪽에 20건이라 30일 치를 다 받을 때까지(최대 CAFE_MAX_PAGES 쪽) 넘겨 본다.
    """
    cutoff = now - timedelta(days=KEEP_DAYS)
    out = []
    for page in range(1, CAFE_MAX_PAGES + 1):
        doc = json.loads(fetch_text(CAFE_LIST % page, timeout=12, headers={
            "Accept": "application/json",
            "Referer": "https://cafe.naver.com/stellive",
        }))
        result = ((doc or {}).get("message") or {}).get("result") or {}
        articles = result.get("articleList") or []
        oldest = None
        for article in articles:
            stamp = article.get("writeDateTimestamp")
            if not stamp:
                continue
            when = datetime.fromtimestamp(int(stamp) / 1000, KST)
            oldest = when if oldest is None else min(oldest, when)
            if when < cutoff:
                continue
            out.append({
                "id": "cafe:%s" % article.get("articleId"),
                "source": "cafe",
                "category": "",
                "title": clean_title(article.get("subject") or ""),
                "start": kst_iso(when),
                "url": CAFE_ARTICLE % article.get("articleId"),
            })
        if not result.get("hasNext") or len(articles) < 20 or (oldest is not None and oldest < cutoff):
            break
    return out


# ---------------------------------------------------------------- 유튜브
def video_type(title):
    if re.search(r"커버|cover|리메이크|remake", title, re.I):
        return "cover"
    if re.search(r"#shorts|#쇼츠|쇼츠", title, re.I):
        return "shorts"
    return "video"


def parse_feed(xml):
    videos = []
    for chunk in xml.split("<entry>")[1:16]:
        video_id = xml_text(tag(chunk, "yt:videoId"))
        if not video_id:
            continue
        title = xml_text(tag(chunk, "title"))
        views = re.search(r'<media:statistics views="(\d+)"', chunk)
        videos.append({
            "id": video_id,
            "title": title,
            "published": xml_text(tag(chunk, "published")),
            "views": int(views.group(1)) if views else 0,
            "type": video_type(title),
        })
    return videos


def youtube_channels():
    out = []
    try:
        members = json.load(open(os.path.join(ROOT, "data", "members.json"), encoding="utf-8"))
    except Exception:  # noqa: BLE001
        members = []
    for member in members:
        channel_id = member.get("youtubeId")
        if not channel_id:
            match = re.search(r"/channel/(UC[\w-]+)", member.get("youtube") or "")
            channel_id = match.group(1) if match else ""
        if channel_id:
            out.append({"slug": member["slug"], "name": member["name"], "channelId": channel_id})
    out.append(OFFICIAL)
    return out


def collect_youtube(now):
    def one(channel):
        try:
            return channel, parse_feed(fetch_text(FEED % channel["channelId"], timeout=15))
        except Exception as exc:  # noqa: BLE001
            print("warn: 유튜브 %s — %s" % (channel["name"], exc))
            return channel, None

    channels = youtube_channels()
    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(one, channels))

    items = []
    ok = 0
    cutoff = now - timedelta(days=KEEP_DAYS)
    for channel, videos in results:
        if videos is None:
            continue
        ok += 1
        official = channel["slug"] == "official"
        for video in videos:
            title = video["title"]
            if not video["published"] or re.search(r"#shorts|쇼츠", title, re.I):
                continue
            try:
                when = datetime.fromisoformat(video["published"]).astimezone(KST)
            except ValueError:
                continue
            if when < cutoff:
                continue
            if official:
                # 공식 채널: 핫클립 같은 일상 클립은 빼고 소식성 영상만.
                if YT_SKIP_RE.search(title):
                    continue
                category = "영상"
                name = "스텔라이브"
            else:
                # 멤버 채널: 커버곡만 소식으로 넣는다.
                if video["type"] != "cover":
                    continue
                category = "커버곡"
                name = channel["name"]
            items.append({
                "id": "yt:%s" % video["id"],
                "source": "youtube",
                "category": category,
                "name": name,
                "title": clean_title(title),
                "start": kst_iso(when),
                "url": "https://www.youtube.com/watch?v=%s" % video["id"],
                "thumbnail": "https://i.ytimg.com/vi/%s/mqdefault.jpg" % video["id"],
                "views": video.get("views", 0),
            })
    return items, ok


# ---------------------------------------------------------------- 합치기·중복 정리
SOURCE_ORDER = {"official": 0, "cafe": 1, "youtube": 2}
SAME_TITLE_DAYS = 3          # 제목이 사실상 같으면 같은 소식으로 보는 최대 간격
KEYWORD_HOURS = 1            # 핵심 낱말을 2개 이상 함께 쓰면 같은 소식으로 보는 최대 간격
STRONG_KEYWORD_MINUTES = 30  # 뚜렷한 핵심 낱말 1개만 같아도 같은 소식으로 보는 최대 간격

# 어느 제목에나 흔히 붙는 말 — 핵심 낱말에서 뺀다.
GENERIC_WORDS = {
    "stellive", "official", "cover", "mv", "video", "shorts", "the", "and", "for",
    "with", "special", "performance", "coming", "soon", "our", "ver",
    "스텔라이브", "스텔라", "공식", "안내", "공개", "발매", "판매", "예고", "오픈",
    "마감", "임박", "기념", "관련", "영상", "사진", "소식", "추가", "품목", "깜짝",
    "선물", "커버", "버전", "공지", "이벤트", "콘서트", "굿즈", "생일",
}
LATIN_WORD = re.compile(r"[a-z][a-z0-9]+")
KOREAN_WORD = re.compile(r"[가-힣]{2,}")
YT_URL = re.compile(r"(?:youtu\.be/|youtube\.com/(?:watch\?(?:.*&)?v=|shorts/|embed/))([\w-]{11})")


def url_key(url):
    """주소를 비교하기 좋게 다듬는다. 유튜브 주소는 영상 ID 만 남김(같은 영상 = 같은 주소)."""
    text = (url or "").strip()
    if not text:
        return ""
    match = YT_URL.search(text)
    if match:
        return "youtube:" + match.group(1)
    return text.split("#", 1)[0].rstrip("/").lower()


def title_key(title):
    return re.sub(r"[^0-9a-z가-힣]", "", html_lib.unescape(title or "").lower())


def bigrams(text):
    return {text[i:i + 2] for i in range(len(text) - 1)} or {text}


def title_similarity(a, b):
    """제목이 사실상 같은지: 2 = 정규화한 제목까지 같음, 1 = 비슷함, 0 = 다름."""
    ka, kb = title_key(a), title_key(b)
    if not ka or not kb:
        return 0
    if ka == kb:
        return 2
    short, long_ = (ka, kb) if len(ka) <= len(kb) else (kb, ka)
    if short in long_ and len(short) / len(long_) >= 0.75:
        return 1
    sa, sb = bigrams(ka), bigrams(kb)
    return 1 if len(sa & sb) / len(sa | sb) >= 0.72 else 0


def similar_title(a, b):
    return title_similarity(a, b) > 0


def keywords(title):
    """제목에서 핵심 낱말(고유어·이름·작품명)만 뽑는다. 흔한 말은 뺀다."""
    text = html_lib.unescape(title or "").lower()
    latin = {w for w in LATIN_WORD.findall(text) if len(w) >= 3 and w not in GENERIC_WORDS}
    korean = {w for w in KOREAN_WORD.findall(text) if w not in GENERIC_WORDS}
    return latin | korean


def strong_keywords(words):
    """한 낱말만 같아도 같은 소식으로 볼 만큼 뚜렷한 낱말(긴 라틴 낱말·긴 한글 낱말)."""
    return {w for w in words
            if (LATIN_WORD.fullmatch(w) and len(w) >= 5)
            or (KOREAN_WORD.fullmatch(w) and len(w) >= 3)}


def match_strength(a, b):
    """두 항목이 같은 소식인지 — (점수, 종류, 시각 차이 초) 또는 None.

    점수가 클수록 확실한 짝이다.
      5 같은 URL
      4 제목이 정규화할 때까지 같음        (3일 안)
      3 제목이 비슷함                      (3일 안)
      2 핵심 낱말 2개 이상 함께 씀         (1시간 안)
      1 뚜렷한 핵심 낱말 1개 함께 씀        (30분 안)
    """
    gap = abs((datetime.fromisoformat(a["start"]) - datetime.fromisoformat(b["start"])).total_seconds())
    if url_key(a.get("url")) and url_key(a.get("url")) == url_key(b.get("url")):
        return 5, "url", gap
    same = title_similarity(a.get("title", ""), b.get("title", ""))
    if same and gap <= SAME_TITLE_DAYS * 86400:
        return (4 if same == 2 else 3), "title", gap
    shared = keywords(a.get("title", "")) & keywords(b.get("title", ""))
    if gap <= KEYWORD_HOURS * 3600 and len(shared) >= 2:
        return 2, "keyword", gap
    if gap <= STRONG_KEYWORD_MINUTES * 60 and strong_keywords(shared):
        return 1, "strong", gap
    return None


def make_card(group):
    """같은 소식을 다루는 항목들을 카드 하나로 묶는다.

    대표(제목·링크)는 공식 뉴스 → 카페 → 유튜브 순으로 고르고, 시각은 시각을 아는
    항목 중 가장 이른 때로 둔다. 출처마다 누를 수 있는 링크(links)를 모두 남긴다.
    """
    ordered = sorted(group, key=lambda it: (SOURCE_ORDER.get(it.get("source"), 9), it.get("start", ""), it["id"]))
    primary = ordered[0]
    links = []
    for it in ordered:
        link = {"source": it["source"], "id": it["id"], "title": it.get("title", ""),
                "start": it.get("start", ""), "url": it.get("url", "")}
        for key in ("category", "name", "thumbnail", "views"):
            if it.get(key):
                link[key] = it[key]
        if it.get("timeUnknown"):
            link["timeUnknown"] = True
        links.append(link)
    known = [it["start"] for it in ordered if not it.get("timeUnknown")]
    time_unknown = not known
    start = min(known) if known else min(it["start"] for it in ordered)
    card = {
        "id": primary["id"],
        "source": primary["source"],
        "sources": [link["source"] for link in links],
        "ids": [link["id"] for link in links],
        "category": next((it.get("category") for it in ordered if it.get("category")), ""),
        "title": primary.get("title", ""),
        "start": start,
        "url": primary.get("url", ""),
        "links": links,
    }
    if time_unknown:
        card["timeUnknown"] = True
    name = next((it.get("name") for it in ordered if it.get("name")), "")
    if name:
        card["name"] = name
    thumbnail = next((it.get("thumbnail") for it in ordered if it.get("thumbnail")), "")
    if thumbnail:
        card["thumbnail"] = thumbnail
    # 유튜브 출처가 있으면(단독이든 묶인 카드든) 카드 대표 조회수로 올린다.
    views = next((it.get("views") for it in ordered if it.get("views")), 0)
    if views:
        card["views"] = views
    return card


def group_items(items):
    """출처가 다르면서 같은 소식을 다루는 항목끼리 묶어 카드 목록으로 만든다.

    한 카드에는 한 출처의 항목을 하나씩만 넣는다(출처 배지와 링크가 1:1 이 된다).
    확실한 짝부터 차례로 이어 붙이고, 이미 같은 출처가 들어 있는 카드끼리는 합치지 않는다.
    그래서 '발매 예고'와 '발매'처럼 다른 공지가 함께 있는 카페 글을 통해
    서로 다른 공식 뉴스 두 개가 한 카드로 섞이지 않는다.
    """
    items = [it for it in items or [] if it and it.get("id") and it.get("source") and it.get("start")]
    parent = {it["id"]: it["id"] for it in items}
    groups = {it["id"]: [it] for it in items}
    sources = {it["id"]: {it["source"]} for it in items}

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    edges = []
    for i, a in enumerate(items):
        for b in items[i + 1:]:
            if a["source"] == b["source"]:
                continue
            match = match_strength(a, b)
            if match:
                edges.append((-match[0], match[2], a["id"], b["id"]))
    edges.sort()
    for _, _, a_id, b_id in edges:
        ra, rb = find(a_id), find(b_id)
        if ra == rb or sources[ra] & sources[rb]:
            continue
        if ra > rb:
            ra, rb = rb, ra
        parent[rb] = ra
        groups[ra].extend(groups.pop(rb))
        sources[ra] |= sources.pop(rb)
    return [make_card(group) for group in groups.values()]


def previous_items(previous):
    """저장해 둔 news.json(카드 목록)에서 원래 출처별 항목을 다시 꺼낸다."""
    out = []
    for card in previous or []:
        if not card or not card.get("id"):
            continue
        links = card.get("links")
        if isinstance(links, list) and links:
            out.extend(dict(link) for link in links if link and link.get("id") and link.get("source"))
        else:
            out.append({key: value for key, value in card.items() if key not in ("sources", "ids", "links")})
    return out


def trim(cards, now):
    cutoff = now - timedelta(days=WINDOW_DAYS)
    out = [it for it in cards
           if it.get("start") and datetime.fromisoformat(it["start"]) >= cutoff]
    out.sort(key=lambda row: (row["start"], row["id"]), reverse=True)
    return out[:MAX_ITEMS]


def merge(previous, live, ok_sources, now):
    by_id = {}
    for item in previous_items(previous):
        if item.get("source") not in ok_sources:
            by_id[item["id"]] = item  # 이번에 못 읽은 소스는 저장해 둔 항목을 그대로 쓴다.
    for item in live:
        if item and item.get("id"):
            by_id[item["id"]] = item
    return trim(group_items(list(by_id.values())), now)


def main():
    path = os.path.join(ROOT, "data", "news.json")
    previous_doc = {}
    if os.path.exists(path):
        try:
            previous_doc = json.load(open(path, encoding="utf-8")) or {}
        except Exception:  # noqa: BLE001
            previous_doc = {}
    previous = previous_doc.get("items") if isinstance(previous_doc.get("items"), list) else []
    now = datetime.now(KST)

    live = []
    ok_sources = set()
    try:
        official = collect_official(now)
        if official:
            live.extend(official)
            ok_sources.add("official")
    except Exception as exc:  # noqa: BLE001
        print("warn: 공식 뉴스를 읽지 못했습니다 — %s" % exc)
    try:
        cafe_items = collect_cafe(now)
        if cafe_items:
            live.extend(cafe_items)
            ok_sources.add("cafe")
    except Exception as exc:  # noqa: BLE001
        print("warn: 카페 공지를 읽지 못했습니다 — %s" % exc)
    try:
        videos, ok = collect_youtube(now)
        if ok:
            live.extend(videos)
            ok_sources.add("youtube")
    except Exception as exc:  # noqa: BLE001
        print("warn: 유튜브를 읽지 못했습니다 — %s" % exc)

    items = merge(previous, live, ok_sources, now)
    if items == previous:
        print("news.json 변경 없음 — 소식 %d건" % len(items))
        return
    payload = {"updatedAt": kst_iso(now), "items": items}
    with open(path, "w", encoding="utf-8") as fp:
        json.dump(payload, fp, ensure_ascii=False, indent=1)
        fp.write("\n")
    print("news.json 갱신 — 소식 %d건 (%s)" % (len(items), ", ".join(sorted(ok_sources)) or "스냅샷만"))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:  # noqa: BLE001 — 워크플로가 깨지지 않도록 조용히 경고만 남긴다
        print("warn: 소식 수집을 건너뜁니다 — %s" % exc)
