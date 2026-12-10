/**
 * 스텔라 온에어 실시간 유튜브·커버곡 API (Vercel Serverless Function)
 *
 * GET /api/youtube → { updatedAt: "2026-12-10T23:40:00+09:00",
 *                      channels: { [slug]: { name, channelId, videos: [...] } } }
 *
 * 유튜브는 채널별 공개 RSS(https://www.youtube.com/feeds/videos.xml?channel_id=...)를 주므로
 * 14명 멤버 채널과 공식 채널(스텔라이브 STELLIVE OFFICIAL)을 병렬로 읽는다. API 키도,
 * 로그인도 필요 없고 한 채널당 한 번의 요청이면 최신 15개(영상·쇼츠·커버곡)가 온다.
 *
 * 응답 구조는 data/youtube.json(GitHub Actions 스냅샷)과 완전히 같아서, index.html 은
 * 이 함수와 정적 스냅샷 중 어느 쪽을 받아도 같은 코드로 그린다. GitHub Pages 처럼 이 함수가
 * 없는 곳에서는 사이트가 data/youtube.json 으로 스스로 대체한다.
 *
 * 유튜브 RSS 는 CDN 에 5분만 담아 둔다(s-maxage=300, stale-while-revalidate=600).
 * 한 사람이 연타로 새로고침해도 유튜브 요청은 5분에 한 번만 나간다.
 * 일부 채널이 실패해도 나머지로 응답하고, 실패한 채널은 번들된 스냅샷 기록을 그대로 쓴다.
 */
const https = require('https');

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const TIMEOUT_MS = 6000; // 채널 하나가 늦어도 10초 함수 제한 안에서 끝난다
const KEEP = 15; // RSS 가 주는 최신 영상 수. scripts/update_youtube.py 와 같은 값
const FEED = 'https://www.youtube.com/feeds/videos.xml?channel_id=';

// 공식 채널(스텔라이브 STELLIVE OFFICIAL). members.json 에 없는 한 곳이라 여기에 둔다.
const OFFICIAL = { slug: 'official', name: '스텔라이브', channelId: 'UC2b4WRE5BZ6SIUWBeJU8rwg' };

const KST_OFFSET_MS = 9 * 3600 * 1000;

function kstIso(ms) {
  return new Date(ms + KST_OFFSET_MS).toISOString().slice(0, 19) + '+09:00';
}

function loadBundled(loader, relPath) {
  // 배포본에 data/*.json 이 함께 번들된다(정적 require 로 추적됨). require 경로가 변수면
  // Vercel 의 파일 추적이 놓치므로, 호출하는 쪽에서 리터럴 require 를 넘긴다.
  try {
    return loader();
  } catch (err) {
    try {
      const fs = require('fs');
      const path = require('path');
      return JSON.parse(fs.readFileSync(path.join(process.cwd(), relPath), 'utf8'));
    } catch (err2) {
      return null;
    }
  }
}

function fetchText(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      { headers: { 'User-Agent': UA, Accept: 'application/atom+xml,application/xml', 'Accept-Language': 'ko-KR,ko;q=0.9' } },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          if (res.statusCode !== 200) {
            const err = new Error('HTTP ' + res.statusCode);
            err.statusCode = res.statusCode;
            return reject(err);
          }
          resolve(Buffer.concat(chunks).toString('utf8'));
        });
        res.on('error', reject);
      }
    );
    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

function xmlText(raw) {
  return String(raw || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();
}

function tag(chunk, name) {
  const match = new RegExp('<' + name + '>([\\s\\S]*?)</' + name + '>').exec(chunk);
  return match ? match[1] : '';
}

/** 영상 종류: 커버곡 / 쇼츠 / 일반 영상. scripts/update_youtube.py 와 같은 규칙. */
function videoType(title) {
  if (/커버|cover|리메이크|remake/i.test(title)) return 'cover';
  if (/#shorts|#쇼츠|쇼츠/i.test(title)) return 'shorts';
  return 'video';
}

function parseFeed(xml) {
  const videos = [];
  const chunks = String(xml || '').split('<entry>').slice(1);
  for (const chunk of chunks.slice(0, KEEP)) {
    const id = xmlText(tag(chunk, 'yt:videoId'));
    if (!id) continue;
    const title = xmlText(tag(chunk, 'title'));
    const published = xmlText(tag(chunk, 'published'));
    const views = Number((/<media:statistics views="(\d+)"/.exec(chunk) || [])[1] || 0);
    videos.push({
      id,
      title,
      url: 'https://www.youtube.com/watch?v=' + id,
      published,
      // 16:9 카드에 맞는 작은 썸네일. RSS 가 주는 hqdefault(4:3) 대신 mqdefault 를 쓴다.
      thumbnail: 'https://i.ytimg.com/vi/' + id + '/mqdefault.jpg',
      views: Number.isFinite(views) ? views : 0,
      type: videoType(title),
    });
  }
  videos.sort((a, b) => (Date.parse(b.published) || 0) - (Date.parse(a.published) || 0));
  return videos;
}

async function channelFeed(channel) {
  const xml = await fetchText(FEED + channel.channelId, TIMEOUT_MS);
  return { name: channel.name, channelId: channel.channelId, videos: parseFeed(xml) };
}

module.exports = async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (req.method && req.method !== 'GET' && req.method !== 'HEAD') {
    res.statusCode = 405;
    res.setHeader('Allow', 'GET, HEAD');
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.end(JSON.stringify({ error: 'method_not_allowed' }));
    return;
  }

  const members = loadBundled(() => require('../data/members.json'), 'data/members.json');
  if (!Array.isArray(members) || !members.length) {
    res.statusCode = 500;
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.end(JSON.stringify({ error: 'members_unavailable' }));
    return;
  }

  const snapshot = loadBundled(() => require('../data/youtube.json'), 'data/youtube.json') || {};
  const stored = (snapshot && snapshot.channels) || {};

  const channels = members
    .filter((m) => m && m.slug && (m.youtubeId || /\/channel\/(UC[\w-]+)/.test(m.youtube || '')))
    .map((m) => ({
      slug: m.slug,
      name: m.name,
      channelId: m.youtubeId || /\/channel\/(UC[\w-]+)/.exec(m.youtube)[1],
    }));
  channels.push(OFFICIAL);

  const results = await Promise.allSettled(channels.map((channel) => channelFeed(channel)));

  const out = {};
  let live = 0;
  channels.forEach((channel, i) => {
    const result = results[i];
    if (result.status === 'fulfilled' && result.value && result.value.videos.length) {
      out[channel.slug] = result.value;
      live += 1;
      return;
    }
    if (result.status === 'rejected') {
      console.warn('warn: 유튜브 %s (%s) — %s', channel.name, channel.channelId, result.reason && result.reason.message);
    }
    const fallback = stored[channel.slug];
    out[channel.slug] = fallback && Array.isArray(fallback.videos)
      ? { name: channel.name, channelId: channel.channelId, videos: fallback.videos.slice(0, KEEP) }
      : { name: channel.name, channelId: channel.channelId, videos: [] };
  });

  const body = JSON.stringify({ updatedAt: kstIso(Date.now()), channels: out });
  res.statusCode = 200;
  // 전 채널이 실패했으면 스냅샷만 돌려주는 것이라 오래 담아 두지 않는다.
  res.setHeader('Cache-Control', live > 0 ? 'public, s-maxage=300, stale-while-revalidate=600' : 'no-store, max-age=0');
  res.setHeader('X-Youtube-Live', String(live));
  res.end(body);
};

// scripts/tests 가 파서를 직접 부를 수 있게 열어 둔다.
module.exports.parseFeed = parseFeed;
module.exports.videoType = videoType;
