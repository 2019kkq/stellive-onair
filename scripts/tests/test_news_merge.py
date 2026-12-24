#!/usr/bin/env python3
"""뉴스 병합·삭제 반영 회귀 테스트(Python 쪽).

GitHub Actions 가 쓰는 scripts/update_news.py 의 group_items / merge 를
scripts/tests/news_merge_cases.json 의 케이스로 돌려 기대값과 맞는지 본다.
Vercel 함수 api/news.js 도 같은 규칙이어야 해서 test_news_merge.js 가 같은 파일을 쓰고,
아래처럼 두 결과를 맞춰 볼 수 있다.

    python3 scripts/tests/test_news_merge.py
    python3 scripts/tests/test_news_merge.py --json > /tmp/py.json
    node scripts/tests/test_news_merge.js --json > /tmp/js.json
    python3 -c "import json;print(json.load(open('/tmp/py.json'))==json.load(open('/tmp/js.json')))"
"""
import argparse
import json
import os
import sys
from datetime import datetime

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(ROOT, "scripts"))
import update_news as U  # noqa: E402

CASES = os.path.join(ROOT, "scripts", "tests", "news_merge_cases.json")


def project(card):
    return {
        "id": card.get("id"),
        "source": card.get("source"),
        "sources": list(card.get("sources") or [card.get("source")]),
        "ids": list(card.get("ids") or [card.get("id")]),
        "start": card.get("start"),
        "timeUnknown": bool(card.get("timeUnknown", False)),
        "category": card.get("category", ""),
        "name": card.get("name", ""),
        "title": card.get("title"),
        "url": card.get("url"),
        "thumbnail": card.get("thumbnail", ""),
        "links": [{"source": l.get("source"), "id": l.get("id"), "title": l.get("title"), "url": l.get("url")}
                  for l in card.get("links") or []],
    }


def run():
    with open(CASES, encoding="utf-8") as fp:
        doc = json.load(fp)
    results = {}
    for case in doc["group_cases"]:
        cards = U.group_items(case["items"])
        results[case["name"]] = {"kind": "group",
                                 "cards": [project(c) for c in sorted(cards, key=lambda c: c["id"])]}
    for case in doc["merge_cases"]:
        cards = U.merge(case["previous"], case["live"], set(case["ok_sources"]), datetime.fromisoformat(case["now"]))
        results[case["name"]] = {"kind": "merge", "cards": [project(c) for c in cards]}
    return doc, results


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--json", action="store_true", help="결과만 JSON 으로 출력")
    args = parser.parse_args()
    doc, results = run()
    if args.json:
        print(json.dumps(results, ensure_ascii=False, indent=1, sort_keys=True))
        return 0

    failures = 0
    for case in doc["group_cases"]:
        got = results[case["name"]]["cards"]
        want = sorted([project(c) for c in case["expect"]], key=lambda c: c["id"])
        ok = got == want
        print(("PASS " if ok else "FAIL ") + "[묶기] " + case["name"])
        if not ok:
            failures += 1
            print("  got :", json.dumps(got, ensure_ascii=False))
            print("  want:", json.dumps(want, ensure_ascii=False))
    for case in doc["merge_cases"]:
        got = results[case["name"]]["cards"]
        want = [project(c) for c in case["expect"]]
        ok = got == want
        print(("PASS " if ok else "FAIL ") + "[삭제] " + case["name"])
        if not ok:
            failures += 1
            print("  got :", json.dumps(got, ensure_ascii=False))
            print("  want:", json.dumps(want, ensure_ascii=False))
    total = len(doc["group_cases"]) + len(doc["merge_cases"])
    print("%d개 케이스 · 실패 %d" % (total, failures))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
