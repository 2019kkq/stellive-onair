#!/usr/bin/env node
/**
 * 카페 글 판정 회귀 테스트(Node 쪽).
 *
 * scripts/tests/judge_cases.json 의 글을 Vercel 함수(api/daily.js)가 쓰는 판정 함수로 돌려
 * 기대값과 맞는지 본다. GitHub Actions 가 쓰는 Python 쪽은 test_judge.py 가 같은 파일로 확인한다.
 * 두 결과가 같은지는 아래처럼 맞춰 본다.
 *
 *     node scripts/tests/test_judge.js
 *     node scripts/tests/test_judge.js --json > /tmp/js.json
 *     python3 scripts/tests/test_judge.py --json > /tmp/py.json && diff /tmp/py.json /tmp/js.json
 */
'use strict';

const fs = require('fs');
const path = require('path');
const handler = require(path.join(__dirname, '..', '..', 'api', 'daily.js'));

const CASES = path.join(__dirname, 'judge_cases.json');

function articleId(caseId) {
  const head = String(caseId).split('-')[0];
  const digits = head.replace(/[^0-9]/g, '');
  return digits || '9999999';
}

function judge(caseItem, members) {
  return handler.articleToRecord(
    { articleId: articleId(caseItem.id), subject: caseItem.subject },
    Number(caseItem.menuId),
    null, // 멤버 게시판은 menuId 로 정해지므로 이름 추정을 거치지 않는다
    members,
    caseItem.readable !== false,
    caseItem.body || '',
    Date.parse(caseItem.written)
  );
}

function main() {
  const wantJson = process.argv.includes('--json');
  const cases = JSON.parse(fs.readFileSync(CASES, 'utf8')).cases;
  const members = []; // 테스트에서는 게시판 이름만 쓴다
  const results = {};
  let failures = 0;

  for (const caseItem of cases) {
    const record = judge(caseItem, members);
    const got = record === null ? null : {
      kind: record.kind,
      category: record.category === undefined ? null : record.category,
      title: record.title,
      start: record.start,
      timeUnknown: record.timeUnknown === undefined ? null : record.timeUnknown,
    };
    const expect = caseItem.expect;
    let ok;
    if (expect === null) ok = got === null;
    else if (got === null) ok = false;
    else ok = Object.keys(expect).every((key) => got[key] === expect[key]);
    results[caseItem.id] = got;
    if (!ok) {
      failures += 1;
      console.log('FAIL ' + caseItem.id + ' — ' + (caseItem.note || ''));
      console.log('  기대: ' + JSON.stringify(expect));
      console.log('  실제: ' + JSON.stringify(got));
    }
  }

  if (wantJson) {
    console.log(JSON.stringify(results));
  } else {
    console.log(cases.length + '개 중 ' + (cases.length - failures) + '개 통과');
  }
  return failures ? 1 : 0;
}

process.exit(main());
