#!/usr/bin/env python3
"""카페 글 판정 회귀 테스트(Python 쪽).

스텔라 온에어의 판정 규칙은 GitHub Actions 가 쓰는 scripts/update_daily.py 와
Vercel 함수 api/daily.js 두 곳에 같은 내용으로 들어 있다. 이 테스트는
scripts/tests/judge_cases.json 의 글을 실제 카페 글 그대로 판정해 기대값과 맞는지 보고,
`--json` 으로 넘기면 결과를 JSON 으로 찍어 test_judge.js 결과와 비교할 수 있게 한다.

    python3 scripts/tests/test_judge.py
    python3 scripts/tests/test_judge.py --json > /tmp/py.json
"""
import argparse
import json
import os
import sys
from datetime import datetime

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(ROOT, "scripts"))
import update_daily as U  # noqa: E402

CASES = os.path.join(ROOT, "scripts", "tests", "judge_cases.json")


def article_id(case):
    """케이스 id 앞자리 숫자를 글 번호로 쓴다(합성 케이스는 고정 번호)."""
    digits = "".join(ch for ch in case["id"].split("-")[0] if ch.isdigit())
    return digits or "9999999"


def judge(case, members):
    written = datetime.fromisoformat(case["written"])
    record = U.article_to_record(
        {"articleId": case["id"], "subject": case["subject"]},
        int(case["menuId"]),
        None,  # 멤버 게시판은 menuId 로 정해지므로 이름 추정을 거치지 않는다
        members,
        bool(case.get("readable", True)),
        case.get("body") or "",
        written,
    )
    return record


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--json", action="store_true", help="결과만 JSON 으로 출력")
    args = parser.parse_args()

    with open(CASES, encoding="utf-8") as fp:
        cases = json.load(fp)["cases"]
    member_names = [name for name in U.MEMBER_MENUS]
    # article_to_record 는 member 인자가 없으면 게시판으로 이름을 정하고,
    # 공지사항만 글 안에서 이름을 찾는다. 테스트에서는 게시판 이름을 그대로 넘긴다.
    results = {}
    failures = 0
    for case in cases:
        member = next((n for n, mid in U.MEMBER_MENUS.items() if mid == int(case["menuId"])), None)
        written = datetime.fromisoformat(case["written"])
        record = U.article_to_record(
            {"articleId": article_id(case), "subject": case["subject"]},
            int(case["menuId"]), member, member_names,
            bool(case.get("readable", True)), case.get("body") or "", written)
        got = None if record is None else {
            "kind": record["kind"],
            "category": record.get("category"),
            "title": record["title"],
            "start": record["start"],
            "timeUnknown": record.get("timeUnknown"),
        }
        expect = case["expect"]
        if expect is None:
            ok = got is None
        elif got is None:
            ok = False
        else:
            ok = all(got.get(key) == value for key, value in expect.items())
        results[case["id"]] = {"ok": ok, "got": got, "expect": expect}
        if not ok:
            failures += 1
            print("FAIL %s — %s" % (case["id"], case.get("note", "")))
            print("  기대: %s" % json.dumps(expect, ensure_ascii=False))
            print("  실제: %s" % json.dumps(got, ensure_ascii=False))
    if args.json:
        print(json.dumps({k: v["got"] for k, v in results.items()}, ensure_ascii=False, sort_keys=True))
    else:
        print("%d개 중 %d개 통과" % (len(cases), len(cases) - failures))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
