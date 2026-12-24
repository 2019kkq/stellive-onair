/**
 * 스텔라 온에어 실시간 소식(뉴스) API (Vercel Serverless Function)
 *
 * GET /api/news → { updatedAt: "2026-12-25T02:40:00+09:00",
 *                   items: [ { id, source, category?, name?, title, start, timeUnknown?, url, thumbnail? } ] }
 *
 * 소스
 *  1. 공식 뉴스  https://stellive.me/news
 *  2. 네이버 카페 공지사항  menuid=130  (공식 뉴스와 같은 글이면 공식 뉴스만 남긴다)
 *  3. 공식 유튜브 채널(스텔라이브)의 새 영상 중 [스텔라 핫클립]·쇼츠를 뺀 소식
 *     + 멤버 14명 채널의 커버곡(쇼츠 제외)
 *
 * scripts/update_news.py 와 같은 규칙·같은 JSON 구조(data/news.json)라서 index.html 은
 * /api/news 와 data/news.json 중 어느 쪽을 받아도 같은 코드로 그린다.
 * X(@StelLive_kr)는 로그인 없이 읽을 수 있는 공개 경로가 막혀 있어(429/빈 응답) 넣지 않았다.
 *
 * 새 소식이 올라오자마자 뜨도록 CDN 에는 60초만 담아 둔다(s-maxage=60, stale-while-revalidate=120).
 * 사이트는 열려 있는 동안 1분마다 이 함수를 다시 불러 새 항목만 끼워 넣는다.
 *
 * 삭제 반영: 소스를 한 번이라도 읽으면 그 소스 항목은 이번에 읽은 목록으로 통째로 바꾼다.
 * 원본에서 글이 내려가면 다음 호출부터 뉴스 탭에서도 사라진다(저장해 둔 항목과 합쳐 두지 않는다).
 * 다만 네트워크 오류·일시적 차단으로 그 소스를 못 읽었을 때만 저장된 스냅샷 항목을 유지한다.
 * 전부 실패하면 스냅샷만 no-store 로 돌려준다.
 */
const https = require('https');

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const CAFE_ID = 29424353;
const NEWS_LIST = 'https://stellive.me/news';
const NEWS_DETAIL = 'https://stellive.me/news/';
const CAFE_LIST =
  'https://apis.naver.com/cafe-web/cafe2/ArticleListV2dot1.json?search.clubid=' +
  CAFE_ID +
  '&search.menuid=130&search.boardtype=L&search.page=';
const CAFE_ARTICLE = 'https://cafe.naver.com/ArticleRead.nhn?clubid=' + CAFE_ID + '&articleid=';
const FEED = 'https://www.youtube.com/feeds/videos.xml?channel_id=';
const OFFICIAL = { slug: 'official', name: '스텔라이브', channelId: 'UC2b4WRE5BZ6SIUWBeJU8rwg' };

const WINDOW_DAYS = 30; // 이 기간 안에 올라온 소식만
const KEEP_DAYS = 30; // 스냅샷에 남기는 기간 · 여기서 새로 받는 범위
const MAX_ITEMS = 60;
const RECENT_DAYS = 2; // 목록에 날짜만 있는 공식 뉴스의 시각을 상세 페이지에서 확인할 기간
const DETAIL_MAX = 4;
const CAFE_MAX_PAGES = 3; // 카페 공지 목록을 넘겨 보는 최대 쪽 수(한 쪽 20건)
const FETCH_TIMEOUT_MS = 4500;
const DETAIL_TIMEOUT_MS = 3000;

const DAY_MS = 86400000;
const KST_OFFSET_MS = 9 * 3600 * 1000;

const NEWS_CATEGORY = { GOODS: '굿즈', MUSIC: '음악', CONTENTS: '콘텐츠', EVENT: '이벤트', OTHERS: '공지' };
const YT_SKIP_RE = /핫클립|#shorts|쇼츠/i;
const SHORTS_RE = /#shorts|쇼츠/i;

function kstIso(ms) {
  return new Date(ms + KST_OFFSET_MS).toISOString().slice(0, 19) + '+09:00';
}

function makeKst(y, m, d, h, mi) {
  return Date.UTC(y, m - 1, d, h || 0, mi || 0) - KST_OFFSET_MS;
}

function loadBundled(loader, relPath) {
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

function fetchText(url, timeoutMs, extraHeaders) {
  return new Promise((resolve, reject) => {
    const headers = Object.assign(
      {
        'User-Agent': UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'ko-KR,ko;q=0.9',
      },
      extraHeaders || {}
    );
    const req = https.get(url, { headers }, (res) => {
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
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

// ---------------------------------------------------------------- 텍스트 helpers
function htmlUnescape(text) {
  return String(text || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function cleanTitle(raw) {
  return htmlUnescape(String(raw || '').replace(/<[^>]+>/g, ' '))
    .replace(/[ \t\u00a0\u200b]+/g, ' ')
    .trim()
    .slice(0, 150);
}

function xmlText(raw) {
  return htmlUnescape(String(raw || '')).trim();
}

function tag(chunk, name) {
  const match = new RegExp('<' + name + '>([\\s\\S]*?)</' + name + '>').exec(chunk);
  return match ? match[1] : '';
}

// ---------------------------------------------------------------- 공식 뉴스
const NEWS_BLOCK_SPLIT = /<div class="bh bh_item item[^"]*">/;
const NEWS_TITLE_RE = /<a href="\/news\/\d+" class="title">\s*<span>([\s\S]*?)<\/span>/;
const NEWS_DATE_RE = /<span class="ff-nn">(\d{4})\.(\d{2})\.(\d{2})<\/span>/;
const NEWS_CAT_RE = /<div class="bh bh_category">[\s\S]*?<span>([^<]+)<\/span>/;
const DETAIL_TIME_RE =
  /<span class="detail_content">\s*(\d{4})\.(\d{2})\.(\d{2})\s+(\d{2}):(\d{2})\s*<\/span>/;

function parseNewsList(page) {
  const items = [];
  const seen = new Set();
  for (const block of String(page || '').split(NEWS_BLOCK_SPLIT).slice(1)) {
    const mId = /href="\/news\/(\d+)"/.exec(block);
    const mTitle = NEWS_TITLE_RE.exec(block);
    const mDate = NEWS_DATE_RE.exec(block);
    if (!mId || !mTitle || !mDate) continue;
    const aid = mId[1];
    if (seen.has(aid)) continue;
    seen.add(aid);
    const mCat = NEWS_CAT_RE.exec(block);
    const catText = mCat ? htmlUnescape(mCat[1]).trim().toUpperCase() : '';
    const y = Number(mDate[1]);
    const mo = Number(mDate[2]);
    const d = Number(mDate[3]);
    const at = makeKst(y, mo, d, 0, 0);
    if (!Number.isFinite(at)) continue;
    items.push({
      aid,
      id: 'news:' + aid,
      source: 'official',
      category: NEWS_CATEGORY[catText] || '',
      title: cleanTitle(mTitle[1]),
      start: kstIso(at),
      timeUnknown: true,
      url: NEWS_DETAIL + aid,
    });
  }
  items.sort((a, b) => (a.start < b.start ? 1 : a.start > b.start ? -1 : 0));
  return items;
}

function parseNewsDetailTime(page) {
  const match = DETAIL_TIME_RE.exec(String(page || ''));
  if (!match) return null;
  const at = makeKst(Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4]), Number(match[5]));
  return Number.isFinite(at) ? at : null;
}

async function collectOfficial(nowMs) {
  const page = await fetchText(NEWS_LIST, FETCH_TIMEOUT_MS);
  let items = parseNewsList(page);
  const cutoff = nowMs - KEEP_DAYS * DAY_MS;
  items = items.filter((it) => Date.parse(it.start) >= cutoff).slice(0, MAX_ITEMS);

  const recent = items
    .filter((it) => Date.parse(it.start) >= nowMs - RECENT_DAYS * DAY_MS)
    .slice(0, DETAIL_MAX);
  await Promise.all(
    recent.map(async (item) => {
      try {
        const detail = await fetchText(NEWS_DETAIL + item.aid, DETAIL_TIMEOUT_MS);
        const when = parseNewsDetailTime(detail);
        if (when !== null) {
          item.start = kstIso(when);
          delete item.timeUnknown;
        }
      } catch (err) {
        console.warn('warn: 공식 뉴스 %s 시각을 읽지 못했습니다 — %s', item.aid, err && err.message);
      }
    })
  );
  for (const item of items) delete item.aid;
  items.sort((a, b) => (a.start < b.start ? 1 : a.start > b.start ? -1 : 0));
  return items;
}

// ---------------------------------------------------------------- 카페 공지
/** 로그인 없이 읽히는 공개 공지사항(menuid=130)만 읽는다. 한 쪽에 20건이라
 *  30일 치를 다 받을 때까지(최대 CAFE_MAX_PAGES 쪽) 넘겨 본다. */
async function collectCafe(nowMs) {
  const cutoff = nowMs - KEEP_DAYS * DAY_MS;
  const out = [];
  for (let page = 1; page <= CAFE_MAX_PAGES; page += 1) {
    const raw = await fetchText(CAFE_LIST + page, FETCH_TIMEOUT_MS, {
      Accept: 'application/json',
      Referer: 'https://cafe.naver.com/stellive',
    });
    const doc = JSON.parse(raw);
    const result = ((((doc || {}).message || {}).result) || {});
    const articles = result.articleList || [];
    let oldest = null;
    for (const article of articles) {
      const stamp = Number(article && article.writeDateTimestamp);
      if (!stamp) continue;
      if (oldest === null || stamp < oldest) oldest = stamp;
      if (stamp < cutoff) continue;
      out.push({
        id: 'cafe:' + article.articleId,
        source: 'cafe',
        category: '',
        title: cleanTitle(article.subject || ''),
        start: kstIso(stamp),
        url: CAFE_ARTICLE + article.articleId,
      });
    }
    if (!result.hasNext || articles.length < 20 || (oldest !== null && oldest < cutoff)) break;
  }
  return out;
}

// ---------------------------------------------------------------- 유튜브
function videoType(title) {
  if (/커버|cover|리메이크|remake/i.test(title)) return 'cover';
  if (/shorts|쇼츠/i.test(title)) return 'shorts';
  return 'video';
}

function parseFeed(xml) {
  const videos = [];
  for (const chunk of String(xml || '').split('<entry>').slice(1, 16)) {
    const id = xmlText(tag(chunk, 'yt:videoId'));
    if (!id) continue;
    const title = xmlText(tag(chunk, 'title'));
    videos.push({ id, title, published: xmlText(tag(chunk, 'published')), type: videoType(title) });
  }
  return videos;
}

function youtubeChannels(members) {
  const out = [];
  for (const m of members || []) {
    if (!m || !m.slug) continue;
    const match = /\/channel\/(UC[\w-]+)/.exec(m.youtube || '');
    const channelId = m.youtubeId || (match ? match[1] : '');
    if (channelId) out.push({ slug: m.slug, name: m.name, channelId });
  }
  out.push(OFFICIAL);
  return out;
}

async function collectYoutube(nowMs, members) {
  const channels = youtubeChannels(members);
  const results = await Promise.allSettled(
    channels.map(async (channel) => {
      const xml = await fetchText(FEED + channel.channelId, FETCH_TIMEOUT_MS, {
        Accept: 'application/atom+xml,application/xml',
      });
      return parseFeed(xml);
    })
  );
  const items = [];
  let ok = 0;
  const cutoff = nowMs - KEEP_DAYS * DAY_MS;
  channels.forEach((channel, i) => {
    const result = results[i];
    if (result.status !== 'fulfilled') {
      console.warn('warn: 유튜브 %s — %s', channel.name, result.reason && result.reason.message);
      return;
    }
    ok += 1;
    const official = channel.slug === 'official';
    for (const video of result.value) {
      const title = video.title;
      if (!video.published || SHORTS_RE.test(title)) continue;
      const at = Date.parse(video.published);
      if (!Number.isFinite(at) || at < cutoff) continue;
      let category;
      let name;
      if (official) {
        if (YT_SKIP_RE.test(title)) continue; // 핫클립 같은 일상 클립은 소식이 아니다
        category = '영상';
        name = '스텔라이브';
      } else {
        if (video.type !== 'cover') continue; // 멤버 채널은 커버곡만
        category = '커버곡';
        name = channel.name;
      }
      items.push({
        id: 'yt:' + video.id,
        source: 'youtube',
        category,
        name,
        title: cleanTitle(title),
        start: kstIso(at),
        url: 'https://www.youtube.com/watch?v=' + video.id,
        thumbnail: 'https://i.ytimg.com/vi/' + video.id + '/mqdefault.jpg',
      });
    }
  });
  return { items, ok };
}

// ---------------------------------------------------------------- 중복 정리·합치기
function titleKey(title) {
  return htmlUnescape(String(title || ''))
    .toLowerCase()
    .replace(/[^0-9a-z가-힣]/g, '');
}

function bigrams(text) {
  const set = new Set();
  for (let i = 0; i < text.length - 1; i += 1) set.add(text.slice(i, i + 2));
  if (!set.size) set.add(text);
  return set;
}

function similarTitle(a, b) {
  const ka = titleKey(a);
  const kb = titleKey(b);
  if (!ka || !kb) return false;
  if (ka === kb) return true;
  const short = ka.length <= kb.length ? ka : kb;
  const long = ka.length <= kb.length ? kb : ka;
  if (long.includes(short) && short.length / long.length >= 0.75) return true;
  const sa = bigrams(ka);
  const sb = bigrams(kb);
  let shared = 0;
  for (const gram of sa) if (sb.has(gram)) shared += 1;
  const union = sa.size + sb.size - shared;
  return union > 0 && shared / union >= 0.72;
}

/** 카페 공지가 공식 뉴스와 같은 소식이면 카페 쪽을 뺀다.
 *  공식 뉴스에 시각이 없으면(timeUnknown) 카페 글의 시각을 옮겨 정확한 순서로 둔다. */
function dedupe(items) {
  const ordered = items.slice().sort((a, b) => (a.start < b.start ? 1 : a.start > b.start ? -1 : 0));
  const officials = ordered.filter((it) => it.source === 'official');
  const kept = [];
  for (const item of ordered) {
    if (item.source === 'cafe') {
      const when = Date.parse(item.start);
      const match = officials.find((other) => {
        const gap = Math.abs(Date.parse(other.start) - when);
        return gap <= 3 * DAY_MS && similarTitle(item.title, other.title);
      });
      if (match) {
        if (match.timeUnknown) {
          match.start = item.start;
          delete match.timeUnknown;
        }
        continue;
      }
    }
    kept.push(item);
  }
  return kept;
}

function trim(items, nowMs) {
  const cutoff = nowMs - WINDOW_DAYS * DAY_MS;
  return items
    .filter((it) => it && it.start && Date.parse(it.start) >= cutoff)
    .sort((a, b) => (a.start < b.start ? 1 : a.start > b.start ? -1 : 0))
    .slice(0, MAX_ITEMS);
}

function merge(previous, live, okSources, nowMs) {
  const byId = new Map();
  for (const item of previous || []) {
    if (!item || !item.id) continue;
    if (!okSources.has(item.source)) byId.set(item.id, item); // 못 읽은 소스는 저장해 둔 항목을 그대로
  }
  for (const item of live) {
    if (item && item.id) byId.set(item.id, item);
  }
  return trim(dedupe([...byId.values()]), nowMs);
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

  const nowMs = Date.now();
  const snapshotDoc = loadBundled(() => require('../data/news.json'), 'data/news.json') || {};
  const previous = Array.isArray(snapshotDoc.items) ? snapshotDoc.items : [];
  const members = loadBundled(() => require('../data/members.json'), 'data/members.json') || [];

  const [officialR, cafeR, youtubeR] = await Promise.allSettled([
    collectOfficial(nowMs),
    collectCafe(nowMs),
    collectYoutube(nowMs, members),
  ]);

  const live = [];
  const okSources = new Set();
  if (officialR.status === 'fulfilled' && officialR.value.length) {
    live.push(...officialR.value);
    okSources.add('official');
  } else if (officialR.status === 'rejected') {
    console.warn('warn: 공식 뉴스를 읽지 못했습니다 — %s', officialR.reason && officialR.reason.message);
  }
  if (cafeR.status === 'fulfilled' && cafeR.value.length) {
    live.push(...cafeR.value);
    okSources.add('cafe');
  } else if (cafeR.status === 'rejected') {
    console.warn('warn: 카페 공지를 읽지 못했습니다 — %s', cafeR.reason && cafeR.reason.message);
  }
  if (youtubeR.status === 'fulfilled' && youtubeR.value.ok) {
    live.push(...youtubeR.value.items);
    okSources.add('youtube');
  } else if (youtubeR.status === 'rejected') {
    console.warn('warn: 유튜브를 읽지 못했습니다 — %s', youtubeR.reason && youtubeR.reason.message);
  }

  const items = merge(previous, live, okSources, nowMs);
  const body = JSON.stringify({ updatedAt: kstIso(nowMs), items });
  res.statusCode = 200;
  if (okSources.size === 0) {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.setHeader('X-News-Source', 'snapshot-only');
  } else {
    // 새 소식이 올라오자마자 뜨도록 CDN 에 60초만 담아 둔다.
    res.setHeader('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=120');
    res.setHeader('X-News-Source', [...okSources].join(','));
  }
  res.setHeader('X-News-Count', String(items.length));
  res.end(body);
};

// scripts/tests 가 파서를 직접 부를 수 있게 열어 둔다.
module.exports.parseNewsList = parseNewsList;
module.exports.parseNewsDetailTime = parseNewsDetailTime;
module.exports.similarTitle = similarTitle;
module.exports.dedupe = dedupe;
module.exports.merge = merge;
