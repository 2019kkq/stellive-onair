/**
 * 스텔라 온에어 실시간 방송 현황 API (Vercel Serverless Function)
 *
 * GET /api/live → { updatedAt, channels: { [치지직 채널 id]: { status, title, start, category, viewers?, thumbnail? } } }
 * viewers(시청자 수)와 thumbnail(방송 화면)은 방송 중일 때만 들어간다.
 *
 * Vercel 은 서버에서 실행되므로 브라우저의 CORS/403 제약 없이 치지직 API 를 직접 조회한다.
 * 응답 구조는 data/live.json(GitHub Actions 가 5분마다 굽는 스냅샷)과 100% 같게 맞춰,
 * index.html 이 둘 중 어느 쪽을 받아도 같은 코드로 그릴 수 있게 한다.
 * GitHub Pages 처럼 이 함수가 없는 곳에서는 사이트가 data/live.json 으로 스스로 대체한다.
 */
const https = require('https');

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const TIMEOUT_MS = 5000;

function loadMembers() {
  // 배포본에 data/members.json 이 함께 번들된다(정적 require 로 추적됨).
  try {
    return require('../data/members.json');
  } catch (e) {
    // 번들에서 빠진 경우 실행 위치에서 한 번 더 찾아본다.
    const fs = require('fs');
    const path = require('path');
    const raw = fs.readFileSync(path.join(process.cwd(), 'data', 'members.json'), 'utf8');
    return JSON.parse(raw);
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

// 치지직이 주는 카테고리 값을 사이트에 보여 줄 이름으로 다듬는다(scripts/update_live.py 와 같은 규칙).
function categoryLabel(value) {
  const v = (value || '').trim();
  if (v.toLowerCase() === 'talk' || v.toLowerCase() === 'just chatting') return '저스트 채팅';
  return v;
}

// 치지직 썸네일 주소의 {type} 자리에는 480·720 같은 크기가 들어간다.
// 카드 폭(약 350px)에 고해상도 화면까지 감당하도록 480을 쓴다. 비어 있으면 기본 이미지를 쓴다.
function thumbUrl(content) {
  const raw =
    (content.liveImageUrl || '').trim() || (content.defaultThumbnailImageUrl || '').trim();
  if (!raw) return '';
  return raw.replace('{type}', '480');
}

function nowKst() {
  const iso = new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString();
  return iso.slice(0, 19) + '+09:00';
}

async function channelState(member) {
  try {
    const data = await fetchJson(
      'https://api.chzzk.naver.com/service/v2/channels/' + member.id + '/live-detail',
      TIMEOUT_MS
    );
    const content = (data && data.content) || {};
    const status = content.status;
    const live = status === 'OPEN';
    const state = {
      status: live ? 'live' : status === 'CLOSE' || status === 'CLOSED' ? 'off' : 'unknown',
      title: (content.liveTitle || '').trim(),
      start: content.openDate || null,
      // 방송 중일 때만 카테고리(게임명·저스트 채팅 등)를 남긴다.
      category: live ? categoryLabel(content.liveCategoryValue) : '',
    };
    if (live) {
      // 방송 중일 때만 시청자 수와 방송 화면 썸네일을 남긴다(오프라인이면 두 필드 모두 없음).
      const viewers = Number(content.concurrentUserCount);
      if (Number.isFinite(viewers) && viewers >= 0) state.viewers = Math.round(viewers);
      const thumb = thumbUrl(content);
      if (thumb) state.thumbnail = thumb;
    }
    return state;
  } catch (err) {
    // 한 채널이 실패해도 나머지는 그대로 돌려주고, 이 채널만 '확인 필요'로 남긴다.
    console.warn('warn: %s (%s) %s', member.name, member.id, err && err.message);
    return { status: 'unknown', title: '', start: null, category: '' };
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

  let members;
  try {
    members = loadMembers();
  } catch (err) {
    res.statusCode = 500;
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'members_unavailable' }));
    return;
  }

  const states = await Promise.all(members.map((m) => channelState(m)));
  const channels = {};
  members.forEach((m, i) => {
    channels[m.id] = states[i];
  });

  const body = JSON.stringify({ updatedAt: nowKst(), channels });

  // 새로고침할 때마다 치지직에서 새로 확인한 값을 그대로 받도록 어떤 캐시도 쓰지 않는다.
  res.statusCode = 200;
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(body);
};
