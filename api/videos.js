/**
 * 스텔라 온에어 실시간 다시보기 API (Vercel Serverless Function)
 *
 * GET /api/videos → { [치지직 채널 id]: [ { title, start, minutes, url, thumbnailImageUrl, published }, ... ] }
 *
 * 응답은 data/videos.json(GitHub Actions 스냅샷)과 100% 같은 구조라, index.html 은
 * 이 함수와 정적 스냅샷 중 어느 쪽을 받아도 같은 코드로 그린다. GitHub Pages 처럼
 * 이 함수가 없는 곳에서는 사이트가 data/videos.json 으로 스스로 대체한다.
 *
 * 14명 채널의 최근 다시보기 20개를 병렬로 조회해, 함께 번들된 data/videos.json 과
 * videoNo 기준으로 합친다. 그래서
 *  - 일부 채널 요청이 실패해도 그 멤버는 저장된 기록을 그대로 돌려주고,
 *  - 최근 20개 밖으로 밀린 옛 다시보기도 남는다(멤버당 최대 60개, scripts/update_videos.py 와 같은 상한).
 * 응답은 CDN 에 60초만 담아 두어(s-maxage=60, stale-while-revalidate=120) 연타해도
 * 치지직 요청은 1분에 한 번만 나가고, 새 다시보기는 1분 안에 보인다.
 */
const https = require('https');

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const TIMEOUT_MS = 6000; // 채널 하나가 늦어도 10초 함수 제한 안에서 끝난다
const KEEP = 60; // scripts/update_videos.py 와 같은 상한
const PAGE_SIZE = 20;

function loadBundled(loader, relPath) {
  // 배포본에 data/*.json 이 함께 번들된다(정적 require 로 추적됨). require 경로가 변수면
  // Vercel 의 파일 추적이 놓치므로, 호출하는 쪽에서 리터럴 require 를 넘긴다.
  try {
    return loader();
  } catch (err) {
    try {
      const fs = require('fs');
      const path = require('path');
      const raw = fs.readFileSync(path.join(process.cwd(), relPath), 'utf8');
      return JSON.parse(raw);
    } catch (err2) {
      return null;
    }
  }
}

function fetchJson(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: {
          'User-Agent': UA,
          Accept: 'application/json',
          'Accept-Language': 'ko-KR,ko;q=0.9',
          Referer: 'https://chzzk.naver.com/',
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8');
          if (res.statusCode !== 200) {
            const err = new Error('HTTP ' + res.statusCode);
            err.statusCode = res.statusCode;
            return reject(err);
          }
          try {
            resolve(JSON.parse(body));
          } catch (err) {
            reject(err);
          }
        });
        res.on('error', reject);
      }
    );
    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

// scripts/update_videos.py 의 iso() 와 같은 규칙: T·시간대가 없으면 KST 로 채운다.
function iso(value) {
  if (!value) return null;
  const v = String(value).trim();
  if (!v) return null;
  if (v.indexOf('T') >= 0 && (v.slice(10).indexOf('+') >= 0 || v.charAt(v.length - 1) === 'Z')) return v;
  return v.replace(' ', 'T') + '+09:00';
}

function videoKey(url) {
  const match = /^https:\/\/chzzk\.naver\.com\/video\/(\d+)\/?(?:[?#].*)?$/.exec(url || '');
  return match ? match[1] : '';
}

function sortMs(row) {
  const t = Date.parse(iso(row && row.start) || '');
  return Number.isFinite(t) ? t : 0;
}

function rowFrom(video) {
  const key = String(video.videoNo || '');
  const duration = video.duration || 0;
  return {
    title: (video.videoTitle || '').trim(),
    start: iso(video.publishDate),
    minutes: duration ? Math.round(duration / 60.0) : null,
    url: 'https://chzzk.naver.com/video/' + key,
    thumbnailImageUrl: video.thumbnailImageUrl || '',
    published: true,
  };
}

async function channelVideos(member, stored) {
  const base = Array.isArray(stored) ? stored.filter((r) => r && r.url) : [];
  try {
    const data = await fetchJson(
      'https://api.chzzk.naver.com/service/v1/channels/' +
        member.id +
        '/videos?size=' +
        PAGE_SIZE +
        '&videoType=REPLAY&pagingType=PAGE',
      TIMEOUT_MS
    );
    const list = ((data && data.content && data.content.data) || []).filter(
      (v) => v && v.videoNo
    );

    // videoNo 기준으로 합친다(이미 있는 기록의 시작 시각·썸네일은 그대로 둔다).
    // 치지직 영상이 아닌 기록(스텔라북 일기처럼 videoNo 가 없는 줄)도 버리지 않고 그대로 남긴다.
    const byKey = new Map();
    for (const row of base) {
      const key =
        videoKey(row.url) || 'row|' + (row.url || '') + '|' + (row.start || '') + '|' + (row.title || '');
      if (!byKey.has(key)) byKey.set(key, row);
    }
    for (const video of list) {
      const key = String(video.videoNo);
      if (byKey.has(key)) continue;
      byKey.set(key, rowFrom(video));
    }
    const rows = [...byKey.values()].sort((a, b) => sortMs(b) - sortMs(a));
    return { rows: rows.slice(0, KEEP), ok: true };
  } catch (err) {
    // 한 채널이 실패해도 나머지는 최신으로 돌려주고, 이 멤버는 저장된 기록을 그대로 쓴다.
    console.warn('warn: %s (%s) %s', member.name, member.id, err && err.message);
    return { rows: base.slice(0, KEEP), ok: false };
  }
}

module.exports = async function handler(req, res) {
  if (req.method && req.method !== 'GET' && req.method !== 'HEAD') {
    res.statusCode = 405;
    res.setHeader('Allow', 'GET, HEAD');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'method_not_allowed' }));
    return;
  }

  const members = loadBundled(() => require('../data/members.json'), 'data/members.json');
  if (!Array.isArray(members) || !members.length) {
    res.statusCode = 500;
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'members_unavailable' }));
    return;
  }

  const snapshot = loadBundled(() => require('../data/videos.json'), 'data/videos.json') || {};

  const results = await Promise.allSettled(
    members.map((m) => channelVideos(m, snapshot[m.id]))
  );

  const out = {};
  let live = 0;
  members.forEach((m, i) => {
    const result = results[i];
    const rows =
      result.status === 'fulfilled' && result.value
        ? result.value.rows
        : Array.isArray(snapshot[m.id])
        ? snapshot[m.id].slice(0, KEEP)
        : [];
    if (result.status === 'fulfilled' && result.value && result.value.ok) live += 1;
    out[m.id] = rows;
  });

  const body = JSON.stringify(out);

  res.statusCode = 200;
  // 1분 캐시: 새로고침해도 최대 1분 안의 값이고, 연타해도 치지직 요청은 1분에 한 번만 나간다.
  // 전 채널이 실패했으면 스냅샷만 돌려주는 것이라 오래 담아 두지 않는다.
  res.setHeader(
    'Cache-Control',
    live > 0 ? 'public, s-maxage=60, stale-while-revalidate=120' : 'no-store, max-age=0'
  );
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(body);
};
