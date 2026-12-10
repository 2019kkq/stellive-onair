#!/usr/bin/env python3
"""멤버 14명과 공식 채널의 최신 유튜브 영상·쇼츠·커버곡을 모아 data/youtube.json 에 쓴다.

GitHub Pages 는 정적 호스팅이라 브라우저가 유튜브 RSS 를 직접 읽을 수 없다(교차 출처 차단).
그래서 GitHub Actions 가 서버 측에서 채널별 공개 RSS 를 읽어 스냅샷을 커밋하고, 사이트는 그
스냅샷을 읽는다. Vercel 배포에서는 api/youtube.js 가 같은 일을 실시간으로 하며, 두 결과의
구조는 완전히 같다(index.html 이 어느 쪽을 받아도 같은 코드로 그린다).

유튜브 RSS 는 채널당 최신 15개를 준다. API 키도 로그인도 필요 없다.
"""
import json
import os
import re
import urllib.request
from datetime import datetime, timedelta, timezone

KST = timezone(timedelta(hours=9))
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
FEED = "https://www.youtube.com/feeds/videos.xml?channel_id=%s"
KEEP = 15  # RSS 가 주는 최신 영상 수. api/youtube.js 와 같은 값

# 공식 채널(스텔라이브 STELLIVE OFFICIAL). members.json 에 없는 한 곳이라 여기에 둔다.
OFFICIAL = {"slug": "official", "name": "스텔라이브", "channelId": "UC2b4WRE5BZ6SIUWBeJU8rwg"}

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


def video_type(title):
    """영상 종류: 커버곡 / 쇼츠 / 일반 영상. api/youtube.js 와 같은 규칙."""
    if re.search(r"커버|cover|리메이크|remake", title, re.I):
        return "cover"
    if re.search(r"#shorts|#쇼츠|쇼츠", title, re.I):
        return "shorts"
    return "video"


def fetch_text(url, timeout=15):
    req = urllib.request.Request(url, headers={
        "User-Agent": UA,
        "Accept": "application/atom+xml,application/xml",
        "Accept-Language": "ko-KR,ko;q=0.9",
    })
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", "replace")


def parse_feed(xml):
    videos = []
    for chunk in xml.split("<entry>")[1:KEEP + 1]:
        video_id = xml_text(tag(chunk, "yt:videoId"))
        if not video_id:
            continue
        title = xml_text(tag(chunk, "title"))
        views = re.search(r'<media:statistics views="(\d+)"', chunk)
        videos.append({
            "id": video_id,
            "title": title,
            "url": "https://www.youtube.com/watch?v=%s" % video_id,
            "published": xml_text(tag(chunk, "published")),
            "thumbnail": "https://i.ytimg.com/vi/%s/mqdefault.jpg" % video_id,
            "views": int(views.group(1)) if views else 0,
            "type": video_type(title),
        })
    videos.sort(key=lambda row: row["published"], reverse=True)
    return videos


def channels():
    members = json.load(open(os.path.join(ROOT, "data", "members.json"), encoding="utf-8"))
    out = []
    for member in members:
        channel_id = member.get("youtubeId")
        if not channel_id:
            match = re.search(r"/channel/(UC[\w-]+)", member.get("youtube") or "")
            channel_id = match.group(1) if match else ""
        if not channel_id:
            print("warn: %s 유튜브 채널 ID 를 알 수 없습니다" % member.get("slug"))
            continue
        out.append({"slug": member["slug"], "name": member["name"], "channelId": channel_id})
    out.append(OFFICIAL)
    return out


def main():
    path = os.path.join(ROOT, "data", "youtube.json")
    previous = {}
    if os.path.exists(path):
        try:
            previous = (json.load(open(path, encoding="utf-8")) or {}).get("channels") or {}
        except Exception:  # noqa: BLE001
            previous = {}

    result = {}
    live = failed = 0
    for channel in channels():
        try:
            videos = parse_feed(fetch_text(FEED % channel["channelId"]))
        except Exception as exc:  # noqa: BLE001
            failed += 1
            print("warn: %s (%s) — %s" % (channel["name"], channel["channelId"], exc))
            old = previous.get(channel["slug"]) or {}
            videos = [v for v in (old.get("videos") or []) if v][:KEEP]
        else:
            live += 1
        result[channel["slug"]] = {
            "name": channel["name"],
            "channelId": channel["channelId"],
            "videos": videos,
        }

    before = json.dumps(previous, sort_keys=True, ensure_ascii=False)
    after = json.dumps(result, sort_keys=True, ensure_ascii=False)
    total = sum(len(row["videos"]) for row in result.values())
    if after != before:
        payload = {
            "updatedAt": datetime.now(KST).isoformat(timespec="seconds"),
            "channels": result,
        }
        with open(path, "w", encoding="utf-8") as fp:
            json.dump(payload, fp, ensure_ascii=False, indent=1, sort_keys=True)
            fp.write("\n")
        print("youtube.json 갱신 — 채널 %d곳 확인(실패 %d), 영상 %d개" % (live, failed, total))
    else:
        print("youtube.json 변경 없음 — 채널 %d곳 확인(실패 %d), 영상 %d개" % (live, failed, total))


if __name__ == "__main__":
    main()
