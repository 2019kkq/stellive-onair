#!/usr/bin/env node
/**
 * 뉴스 병합·삭제 반영 회귀 테스트(Node 쪽).
 *
 * Vercel 함수(api/news.js)의 groupItems / merge 를 scripts/tests/news_merge_cases.json 의
 * 케이스로 돌려 기대값과 맞는지 본다. GitHub Actions 가 쓰는 Python 쪽은 test_news_merge.py 가
 * 같은 파일로 확인한다.
 *
 *     node scripts/tests/test_news_merge.js
 *     node scripts/tests/test_news_merge.js --json > /tmp/js.json
 */
'use strict';

const fs = require('fs');
const path = require('path');
const handler = require(path.join(__dirname, '..', '..', 'api', 'news.js'));

const CASES = path.join(__dirname, 'news_merge_cases.json');

function project(card) {
  return {
    id: card.id,
    source: card.source,
    sources: Array.isArray(card.sources) && card.sources.length ? card.sources.slice() : [card.source],
    ids: Array.isArray(card.ids) && card.ids.length ? card.ids.slice() : [card.id],
    start: card.start,
    timeUnknown: Boolean(card.timeUnknown),
    category: card.category || '',
    name: card.name || '',
    title: card.title,
    url: card.url,
    thumbnail: card.thumbnail || '',
    links: (card.links || []).map((l) => ({ source: l.source, id: l.id, title: l.title, url: l.url })),
  };
}

function run(doc) {
  const results = {};
  for (const c of doc.group_cases) {
    const cards = handler
      .groupItems(c.items)
      .map(project)
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    results[c.name] = { kind: 'group', cards };
  }
  for (const c of doc.merge_cases) {
    const cards = handler.merge(c.previous, c.live, new Set(c.ok_sources), Date.parse(c.now)).map(project);
    results[c.name] = { kind: 'merge', cards };
  }
  return results;
}

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = sortKeys(value[key]);
    return out;
  }
  return value;
}

function main() {
  const wantJson = process.argv.includes('--json');
  const doc = JSON.parse(fs.readFileSync(CASES, 'utf8'));
  const results = run(doc);
  if (wantJson) {
    console.log(JSON.stringify(sortKeys(results), null, 1));
    return 0;
  }

  let failures = 0;
  for (const c of doc.group_cases) {
    const got = JSON.stringify(results[c.name].cards);
    const want = JSON.stringify(c.expect.map(project).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)));
    const ok = got === want;
    console.log((ok ? 'PASS ' : 'FAIL ') + '[묶기] ' + c.name);
    if (!ok) {
      failures += 1;
      console.log('  got :', got);
      console.log('  want:', want);
    }
  }
  for (const c of doc.merge_cases) {
    const got = JSON.stringify(results[c.name].cards);
    const want = JSON.stringify(c.expect.map(project));
    const ok = got === want;
    console.log((ok ? 'PASS ' : 'FAIL ') + '[삭제] ' + c.name);
    if (!ok) {
      failures += 1;
      console.log('  got :', got);
      console.log('  want:', want);
    }
  }
  const total = doc.group_cases.length + doc.merge_cases.length;
  console.log(`${total}개 케이스 · 실패 ${failures}`);
  return failures ? 1 : 0;
}

process.exit(main());
