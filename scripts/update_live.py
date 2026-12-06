#!/usr/bin/env python3
"""치지직 채널 14명의 방송 상태를 조회해 data/live.json 을 갱신한다.

GitHub Pages 는 정적 호스팅이라 브라우저가 api.chzzk.naver.com 을 직접 호출할 수 없다
(치지직이 해외/교차 출처 Origin 요청을 403 으로 막고 CORS 헤더를 주지 않음).
그래서 GitHub Actions 가 서버 측에서 수집해 JSON 스냅샷을 커밋하고, 사이트는 그 스냅샷을 읽는다.
"""
import json
import os
import time
import urllib.request
from datetime import datetime, timedelta, timezone

KST = timezone(timedelta(hours=9))
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")


def fetch_json(url, timeout=15, tries=3):
    last = None
    for attempt in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return json.loads(resp.read().decode("utf-8", "replace"), strict=False)
        except Exception as exc:  # noqa: BLE001
            last = exc
            time.sleep(0.8 * (attempt + 1))
    raise last


def category_label(content):
    """치지직이 주는 카테고리 값을 사이트에 보여 줄 이름으로 다듬는다."""
    value = (content.get("liveCategoryValue") or "").strip()
    if value.lower() in ("talk", "just chatting"):
        return "저스트 채팅"
    return value


def thumb_url(content):
    """치지직 썸네일 주소의 {type} 자리에 크기를 넣는다(카드 폭에 맞춰 480).

    liveImageUrl 이 비어 있으면 defaultThumbnailImageUrl 로 대신한다.
    """
    raw = (content.get("liveImageUrl") or "").strip() or (content.get("defaultThumbnailImageUrl") or "").strip()
    if not raw:
        return ""
    return raw.replace("{type}", "480")


def viewers(content):
    """concurrentUserCount 를 정수로. 값이 없거나 숫자가 아니면 None."""
    try:
        value = int(content.get("concurrentUserCount"))
    except (TypeError, ValueError):
        return None
    return value if value >= 0 else None


def main():
    members = json.load(open(os.path.join(ROOT, "data", "members.json"), encoding="utf-8"))
    path = os.path.join(ROOT, "data", "live.json")
    previous = {}
    if os.path.exists(path):
        try:
            previous = json.load(open(path, encoding="utf-8")).get("channels") or {}
        except Exception:  # noqa: BLE001
            previous = {}

    channels = {}
    for member in members:
        cid = member["id"]
        try:
            data = fetch_json("https://api.chzzk.naver.com/service/v2/channels/%s/live-detail" % cid)
            content = data.get("content") or {}
            status = content.get("status")
            live = status == "OPEN"
            channels[cid] = {
                "status": "live" if live else ("off" if status in ("CLOSE", "CLOSED") else "unknown"),
                "title": (content.get("liveTitle") or "").strip(),
                "start": content.get("openDate") or None,
                # 방송 중일 때만 카테고리(게임명·저스트 채팅 등)를 남긴다.
                "category": category_label(content) if live else "",
            }
            if live:
                # 방송 중일 때만 시청자 수와 방송 화면 썸네일을 남긴다(index.html·api/live.js 와 같은 규칙).
                count = viewers(content)
                if count is not None:
                    channels[cid]["viewers"] = count
                thumb = thumb_url(content)
                if thumb:
                    channels[cid]["thumbnail"] = thumb
        except Exception as exc:  # noqa: BLE001
            print("warn: %s (%s) %s" % (member["name"], member["slug"], exc))
            channels[cid] = previous.get(cid) or {"status": "unknown", "title": "", "start": None, "category": ""}

    payload = {
        "updatedAt": datetime.now(KST).isoformat(timespec="seconds"),
        "channels": channels,
    }
    with open(path, "w", encoding="utf-8") as fp:
        json.dump(payload, fp, ensure_ascii=False, indent=1)
        fp.write("\n")
    live = [k for k, v in channels.items() if v["status"] == "live"]
    print("live.json updated — %d개 채널 중 %d개 방송 중" % (len(channels), len(live)))


if __name__ == "__main__":
    main()
