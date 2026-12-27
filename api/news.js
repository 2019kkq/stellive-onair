/**
 * 스텔라 온에어 실시간 뉴스 API (Vercel Serverless Function)
 *
 * GET /api/news → { updatedAt: "2026-12-25T02:40:00+09:00",
 *                   items: [ { id, source, sources, ids, category?, name?, title, start,
 *                              timeUnknown?, url, thumbnail?, views?, links: [ { source, id, title, start, url, ... } ] } ] }
 *
 * views 는 유튜브 출처가 있는 카드에만 붙는다(유튜브 RSS 의 media:statistics 조회수).
 *
 * 소스
 *  1. 공식 뉴스  https://stellive.me/news
 *  2. 네이버 카페 공지사항  menuid=130
 *  3. 공식 유튜브 채널(스텔라이브)의 새 영상 중 [스텔라 핫클립]·쇼츠를 뺀 소식
 *     + 멤버 14명 채널의 커버곡(쇼츠 제외)
 *
 * 같은 소식이 공식 뉴스·카페 공지·유튜브에 나뉘어 올라오면(제목이 같거나 비슷하거나, 가까운 시각에
 * 같은 핵심 낱말을 씀) 카드 하나로 묶어 sources·links 에 출처를 모두 남긴다.
 * 카드의 id 는 대표 항목의 id 이고, ids 에 묶인 항목 id 를 모두 적어 둔다(사이트의 '새 소식' 판정용).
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
 * 묶인 카드에서는 그 출처만 빠지고 나머지 출처는 남으며, 모든 출처가 사라지면 카드도 사라진다.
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
    const views = Number((/<media:statistics views="(\d+)"/.exec(chunk) || [])[1] || 0);
    videos.push({
      id,
      title,
      published: xmlText(tag(chunk, 'published')),
      views: Number.isFinite(views) ? views : 0,
      type: videoType(title),
    });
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
        views: video.views || 0,
      });
    }
  });
  return { items, ok };
}

// ---------------------------------------------------------------- 중복 정리·합치기
// scripts/update_news.py 와 같은 규칙이어야 한다(테스트: scripts/tests/test_news_merge.py·.js).
const SOURCE_ORDER = { official: 0, cafe: 1, youtube: 2 };
const SAME_TITLE_DAYS = 3; // 제목이 사실상 같으면 같은 소식으로 보는 최대 간격
const KEYWORD_HOURS = 1; // 핵심 낱말을 2개 이상 함께 쓰면 같은 소식으로 보는 최대 간격
const STRONG_KEYWORD_MINUTES = 30; // 뚜렷한 핵심 낱말 1개만 같아도 같은 소식으로 보는 최대 간격

// 어느 제목에나 흔히 붙는 말 — 핵심 낱말에서 뺀다.
const GENERIC_WORDS = new Set([
  'stellive', 'official', 'cover', 'mv', 'video', 'shorts', 'the', 'and', 'for',
  'with', 'special', 'performance', 'coming', 'soon', 'our', 'ver',
  '스텔라이브', '스텔라', '공식', '안내', '공개', '발매', '판매', '예고', '오픈',
  '마감', '임박', '기념', '관련', '영상', '사진', '소식', '추가', '품목', '깜짝',
  '선물', '커버', '버전', '공지', '이벤트', '콘서트', '굿즈', '생일',
]);
const LATIN_WORD = /^[a-z][a-z0-9]+$/;
const KOREAN_WORD = /^[가-힣]{2,}$/;
const YT_URL = /(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/))([\w-]{11})/;

/** 주소를 비교하기 좋게 다듬는다. 유튜브 주소는 영상 ID 만 남김(같은 영상 = 같은 주소). */
function urlKey(url) {
  const text = String(url || '').trim();
  if (!text) return '';
  const match = YT_URL.exec(text);
  if (match) return 'youtube:' + match[1];
  return text.split('#')[0].replace(/\/+$/, '').toLowerCase();
}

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

/** 제목이 사실상 같은지: 2 = 정규화한 제목까지 같음, 1 = 비슷함, 0 = 다름. */
function titleSimilarity(a, b) {
  const ka = titleKey(a);
  const kb = titleKey(b);
  if (!ka || !kb) return 0;
  if (ka === kb) return 2;
  const short = ka.length <= kb.length ? ka : kb;
  const long = ka.length <= kb.length ? kb : ka;
  if (long.includes(short) && short.length / long.length >= 0.75) return 1;
  const sa = bigrams(ka);
  const sb = bigrams(kb);
  let shared = 0;
  for (const gram of sa) if (sb.has(gram)) shared += 1;
  const union = sa.size + sb.size - shared;
  return union > 0 && shared / union >= 0.72 ? 1 : 0;
}

function similarTitle(a, b) {
  return titleSimilarity(a, b) > 0;
}

/** 제목에서 핵심 낱말(고유어·이름·작품명)만 뽑는다. 흔한 말은 뺀다. */
function keywords(title) {
  const text = htmlUnescape(String(title || '')).toLowerCase();
  const out = new Set();
  for (const word of text.match(/[a-z][a-z0-9]+/g) || []) {
    if (word.length >= 3 && !GENERIC_WORDS.has(word)) out.add(word);
  }
  for (const word of text.match(/[가-힣]{2,}/g) || []) {
    if (!GENERIC_WORDS.has(word)) out.add(word);
  }
  return out;
}

/** 한 낱말만 같아도 같은 소식으로 볼 만큼 뚜렷한 낱말(긴 라틴 낱말·긴 한글 낱말). */
function strongKeywords(words) {
  const out = [];
  for (const word of words) {
    if ((LATIN_WORD.test(word) && word.length >= 5) || (KOREAN_WORD.test(word) && word.length >= 3)) {
      out.push(word);
    }
  }
  return out;
}

/** 두 항목이 같은 소식인지 — { score, kind, gap } 또는 null.
 *  5 같은 URL · 4 제목이 정규화할 때까지 같음(3일) · 3 제목이 비슷함(3일) ·
 *  2 핵심 낱말 2개 이상 함께 씀(1시간) · 1 뚜렷한 핵심 낱말 1개 함께 씀(30분) */
function matchStrength(a, b) {
  const gap = Math.abs(Date.parse(a.start) - Date.parse(b.start));
  if (urlKey(a.url) && urlKey(a.url) === urlKey(b.url)) return { score: 5, kind: 'url', gap };
  const same = titleSimilarity(a.title || '', b.title || '');
  if (same && gap <= SAME_TITLE_DAYS * DAY_MS) {
    return { score: same === 2 ? 4 : 3, kind: 'title', gap };
  }
  const ka = keywords(a.title || '');
  const shared = new Set();
  for (const word of keywords(b.title || '')) if (ka.has(word)) shared.add(word);
  if (gap <= KEYWORD_HOURS * 3600000 && shared.size >= 2) return { score: 2, kind: 'keyword', gap };
  if (gap <= STRONG_KEYWORD_MINUTES * 60000 && strongKeywords(shared).length) {
    return { score: 1, kind: 'strong', gap };
  }
  return null;
}

/** 같은 소식을 다루는 항목들을 카드 하나로 묶는다.
 *  대표(제목·링크)는 공식 뉴스 → 카페 → 유튜브 순으로 고르고, 시각은 시각을 아는 항목 중
 *  가장 이른 때로 둔다. 출처마다 누를 수 있는 링크(links)를 모두 남긴다. */
function makeCard(group) {
  const ordered = group.slice().sort((a, b) => {
    const oa = SOURCE_ORDER[a.source] === undefined ? 9 : SOURCE_ORDER[a.source];
    const ob = SOURCE_ORDER[b.source] === undefined ? 9 : SOURCE_ORDER[b.source];
    if (oa !== ob) return oa - ob;
    if (a.start !== b.start) return a.start < b.start ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  const primary = ordered[0];
  const links = ordered.map((it) => {
    const link = { source: it.source, id: it.id, title: it.title || '', start: it.start || '', url: it.url || '' };
    if (it.category) link.category = it.category;
    if (it.name) link.name = it.name;
    if (it.thumbnail) link.thumbnail = it.thumbnail;
    if (it.views) link.views = it.views;
    if (it.timeUnknown) link.timeUnknown = true;
    return link;
  });
  const known = ordered.filter((it) => !it.timeUnknown).map((it) => it.start);
  const timeUnknown = known.length === 0;
  const start = (timeUnknown ? ordered.map((it) => it.start) : known).reduce((m, s) => (s < m ? s : m));
  const card = {
    id: primary.id,
    source: primary.source,
    sources: links.map((link) => link.source),
    ids: links.map((link) => link.id),
    category: (ordered.find((it) => it.category) || {}).category || '',
    title: primary.title || '',
    start,
    url: primary.url || '',
    links,
  };
  if (timeUnknown) card.timeUnknown = true;
  const named = ordered.find((it) => it.name);
  if (named) card.name = named.name;
  const thumbed = ordered.find((it) => it.thumbnail);
  if (thumbed) card.thumbnail = thumbed.thumbnail;
  // 유튜브 출처가 있으면(단독이든 묶인 카드든) 카드 대표 조회수로 올린다.
  const viewed = ordered.find((it) => it.views);
  if (viewed) card.views = viewed.views;
  return card;
}

/** 출처가 다르면서 같은 소식을 다루는 항목끼리 묶어 카드 목록으로 만든다.
 *  한 카드에는 한 출처의 항목을 하나씩만 넣는다(출처 배지와 링크가 1:1 이 된다).
 *  확실한 짝부터 차례로 이어 붙이고, 이미 같은 출처가 들어 있는 카드끼리는 합치지 않는다. */
function groupItems(items) {
  const list = (items || []).filter((it) => it && it.id && it.source && it.start);
  const parent = new Map();
  const groups = new Map();
  const sources = new Map();
  for (const it of list) {
    parent.set(it.id, it.id);
    groups.set(it.id, [it]);
    sources.set(it.id, new Set([it.source]));
  }
  const find = (x) => {
    let cur = x;
    while (parent.get(cur) !== cur) cur = parent.get(cur);
    return cur;
  };
  const edges = [];
  for (let i = 0; i < list.length; i += 1) {
    for (let j = i + 1; j < list.length; j += 1) {
      const a = list[i];
      const b = list[j];
      if (a.source === b.source) continue;
      const m = matchStrength(a, b);
      if (m) edges.push({ score: m.score, gap: m.gap, a: a.id, b: b.id });
    }
  }
  edges.sort((x, y) => {
    if (x.score !== y.score) return y.score - x.score;
    if (x.gap !== y.gap) return x.gap - y.gap;
    if (x.a !== y.a) return x.a < y.a ? -1 : 1;
    return x.b < y.b ? -1 : x.b > y.b ? 1 : 0;
  });
  for (const edge of edges) {
    let ra = find(edge.a);
    let rb = find(edge.b);
    if (ra === rb) continue;
    const sa = sources.get(ra);
    const sb = sources.get(rb);
    let collide = false;
    for (const s of sb) if (sa.has(s)) collide = true;
    if (collide) continue;
    if (ra > rb) {
      const t = ra;
      ra = rb;
      rb = t;
    }
    parent.set(rb, ra);
    groups.get(ra).push(...groups.get(rb));
    groups.delete(rb);
    for (const s of sources.get(rb)) sources.get(ra).add(s);
    sources.delete(rb);
  }
  return [...groups.values()].map(makeCard);
}

/** 저장해 둔 news.json(카드 목록)에서 원래 출처별 항목을 다시 꺼낸다. */
function previousItems(previous) {
  const out = [];
  for (const card of previous || []) {
    if (!card || !card.id) continue;
    if (Array.isArray(card.links) && card.links.length) {
      for (const link of card.links) {
        if (link && link.id && link.source) out.push(Object.assign({}, link));
      }
    } else {
      const item = {};
      for (const key of Object.keys(card)) {
        if (key !== 'sources' && key !== 'ids' && key !== 'links') item[key] = card[key];
      }
      out.push(item);
    }
  }
  return out;
}

function trim(items, nowMs) {
  const cutoff = nowMs - WINDOW_DAYS * DAY_MS;
  return items
    .filter((it) => it && it.start && Date.parse(it.start) >= cutoff)
    .sort((a, b) => {
      if (a.start !== b.start) return a.start < b.start ? 1 : -1;
      return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
    })
    .slice(0, MAX_ITEMS);
}

function merge(previous, live, okSources, nowMs) {
  const byId = new Map();
  for (const item of previousItems(previous)) {
    if (!okSources.has(item.source)) byId.set(item.id, item); // 못 읽은 소스는 저장해 둔 항목을 그대로
  }
  for (const item of live) {
    if (item && item.id) byId.set(item.id, item);
  }
  return trim(groupItems([...byId.values()]), nowMs);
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
module.exports.titleSimilarity = titleSimilarity;
module.exports.keywords = keywords;
module.exports.matchStrength = matchStrength;
module.exports.groupItems = groupItems;
module.exports.previousItems = previousItems;
module.exports.merge = merge;
