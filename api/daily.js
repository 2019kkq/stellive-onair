/**
 * 스텔라 온에어 실시간 공지·예정 방송 API (Vercel Serverless Function)
 *
 * GET /api/daily → { records: [...], updatedAt: "2026-12-06T13:20:00+09:00" }
 *
 * GitHub Pages 는 정적 호스팅이라 브라우저가 네이버 카페 API 를 직접 부를 수 없고(교차 출처 차단),
 * GitHub Actions 스냅샷은 cron 이 밀리면 몇 시간씩 묵는다. 이 함수는 Vercel 서버에서
 * 카페 공지사항(menuId=130)과 멤버 게시판 14곳을 직접 조회해 scripts/update_daily.py 와
 * 완전히 같은 규칙·같은 JSON 구조(data/daily.json)로 돌려준다.
 * 그래서 index.html 은 /api/daily 와 data/daily.json 중 어느 쪽을 받아도 같은 코드로 그린다.
 *
 * 카페 부담을 줄이기 위해
 *  - 응답을 CDN 에 30초만 담아 둔다(s-maxage=30, stale-while-revalidate=60).
 *    한 사람이 연타로 새로고침해도 카페 요청은 30초에 한 번만 나간다.
 *  - 본문 조회는 이번 요청에서 새로 올라온 글(캐시·스냅샷에 없는 글)만, 요청당 최대 8건.
 *  - 이미 data/daily.json 에 판정이 있는 글은 다시 부르지 않는다.
 *  - 일부 게시판이 실패해도 나머지로 응답하고, 전부 실패하면 스냅샷만 돌려준다(no-store).
 */
const https = require('https');

const CAFE_ID = 29424353;
const NOTICE_MENU = 130;
const ARTICLE_URL = 'https://cafe.naver.com/ArticleRead.nhn?clubid=' + CAFE_ID + '&articleid=';
const LIST_API =
  'https://apis.naver.com/cafe-web/cafe2/ArticleListV2dot1.json?search.clubid=' +
  CAFE_ID +
  '&search.menuid=';
const LIST_API_TAIL = '&search.page=1&search.boardtype=L';
const ARTICLE_API = 'https://apis.naver.com/cafe-web/cafe-articleapi/v2.1/cafes/' + CAFE_ID + '/articles/';

// 멤버 개인 게시판 menuid — scripts/update_daily.py 와 같은 값.
const MEMBER_MENUS = {
  '아야츠노 유니': 134,
  '사키하네 후야': 382,
  '시라유키 히나': 149,
  '네네코 마시로': 150,
  '아카네 리제': 151,
  '아라하시 타비': 152,
  '텐코 시부키': 250,
  '아오쿠모 린': 251,
  '하나코 나나': 252,
  '유즈하 리코': 253,
  '시즈키 토아': 429,
  '코가네 랑': 430,
  '하나요 히요리': 431,
  '토키노 메리': 432,
};

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const MAX_AGE_DAYS = 3; // 이 기간 안에 올라온 글만 새로 판정한다
const MAX_BODY_PER_RUN = 20; // 요청 한 번에 본문을 확인하는 글 수 (카페 부담 제한)
const MAX_RECORDS = 80; // data/daily.json 과 같은 상한
const RETENTION_NOTICE_DAYS = 14;
const RETENTION_SCHEDULE_HOURS = 36;
const LIST_TIMEOUT_MS = 5000;
const BODY_TIMEOUT_MS = 4000;
const LIST_CONCURRENCY = 5;
const BODY_CONCURRENCY = 5;
const SOFT_DEADLINE_MS = 7000; // 이 시각을 넘으면 본문 조회를 그만둔다(함수 10초 제한 대비)

const CANCEL_KEYWORDS = ['휴방', '결방', '방송없', '방송취소', '방송을취소', '쉬어갑니다', '쉬는날'];
const PLAN_KEYWORDS = ['방송', '방숑', '방소', '방성', '방쥐', '방공', '라이브', '일정', '합방', '생방',
  '오늘', '오눌', '오느', '오뉼', '오뉴', '오누', '오능',
  '이따', '곧 ', '만나', '봅시다', '봐요', '올게', '올께', '옵니', '켤게', '켜요'];
const TODAY_KEYWORDS = ['오늘', '오눌', '오느', '오뉼', '오뉴', '오누', '오능', '방송공지', '방송일정', '일정'];

const TAG_RE = /<[^>]+>/g;
const SPACE_RE = /[ \t\u00a0\u200b]+/g;
const TIME_RE =
  /(?<![0-9:])(?:(오전|오후|아침|점심|낮|저녁|밤|새벽)\s*)?([0-9]{1,2})\s*(?:시|:|：)\s*([0-9]{1,2})?\s*분?/g;
const DATE_RE = /(?:([0-9]{1,2})\s*월\s*)?([0-9]{1,2})\s*일/;
const PM_MARKS = ['오후', '낮', '점심', '저녁', '밤'];

const KST_OFFSET_MS = 9 * 3600 * 1000;
const DAY_MS = 86400000;

// scripts/update_daily.py 의 PINNED_NOTICES 와 같은 값. 카페 자동 수집에는 없지만
// 공식 공지 칸에 남겨 둘 스텔라이브 공식 X 안내.
const PINNED_NOTICES = [
  {
    kind: 'notice',
    official: true,
    name: '스텔라이브',
    title: "시라유키 히나, '아주르 프로밀리아' 한국 OST '별빛 걸음(Starlight Step)' 발매",
    start: '2026-11-27T12:05:35+09:00',
    minutes: null,
    category: '일반',
    url: 'https://x.com/StelLive_kr/status/2126150416824144130',
  },
  {
    kind: 'notice',
    official: true,
    name: '스텔라이브',
    title: "아야츠노 유니, '호랑이 들어와요 2' 오프닝곡 '자그만 기적(A Tiny Miracle)' MV 공개",
    start: '2026-11-27T17:03:18+09:00',
    minutes: null,
    category: '일반',
    url: 'https://x.com/StelLive_kr/status/2126225339458457907',
  },
];

// ---------------------------------------------------------------- 시각 helpers
const kstDayIndex = (ms) => Math.floor((ms + KST_OFFSET_MS) / DAY_MS);

function dayFromIndex(idx) {
  const d = new Date(idx * DAY_MS);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() };
}

function makeKst(y, m, d, h, mi) {
  return Date.UTC(y, m - 1, d, h, mi) - KST_OFFSET_MS;
}

function kstIso(ms) {
  return new Date(ms + KST_OFFSET_MS).toISOString().slice(0, 19) + '+09:00';
}

function parseIso(value) {
  const t = Date.parse(value || '');
  return Number.isFinite(t) ? t : null;
}

// ---------------------------------------------------------------- 텍스트 helpers
function htmlUnescape(text) {
  const named = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', middot: '·',
    hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', bull: '•',
  };
  return text.replace(/&(#[xX]?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, body) => {
    if (body[0] === '#') {
      const hex = body[1] === 'x' || body[1] === 'X';
      const code = parseInt(hex ? body.slice(2) : body.slice(1), hex ? 16 : 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : whole;
    }
    return named[body] === undefined ? whole : named[body];
  });
}

function cleanText(raw) {
  let text = String(raw || '');
  text = text.replace(/<br\s*\/?>/gi, '\n');
  text = text.replace(/<\/p>/gi, '\n');
  text = text.replace(TAG_RE, ' ');
  text = htmlUnescape(text);
  text = text.replace(SPACE_RE, ' ');
  text = text.replace(/\n\s*\n+/g, '\n');
  return text.trim();
}

function cleanTitle(raw) {
  return htmlUnescape(String(raw || '').replace(SPACE_RE, ' ')).trim().slice(0, 150);
}

// ---------------------------------------------------------------- 시간·날짜 해석
/** (명시성, 시, 분, 표기) 목록. 명시성은 오전/오후 표기가 있으면 true. */
function parseTimeMatches(text) {
  const out = [];
  TIME_RE.lastIndex = 0;
  let match;
  while ((match = TIME_RE.exec(text)) !== null) {
    const mark = match[1] || null;
    const hour = parseInt(match[2], 10);
    const minute = match[3] ? parseInt(match[3], 10) : 0;
    if (!Number.isFinite(hour) || !Number.isFinite(minute)) continue;
    if (minute > 59 || hour > 24 || hour === 0) continue;
    out.push({ explicit: mark !== null, hour, minute, mark });
    if (match.index === TIME_RE.lastIndex) TIME_RE.lastIndex += 1;
  }
  return out;
}

const dayIndexOf = (day) => kstDayIndex(makeKst(day.y, day.m, day.d, 0, 0));

/** 글 안의 날짜 표현. 못 찾으면 작성일. */
function resolveDate(text, refMs) {
  const match = DATE_RE.exec(text);
  if (match) {
    const ref = dayFromIndex(kstDayIndex(refMs));
    const month = match[1] ? parseInt(match[1], 10) : ref.m;
    const day = parseInt(match[2], 10);
    let found = { y: ref.y, m: month, d: day };
    if (!isRealDate(found)) return { day: ref, pinned: false };
    // 12월 글에서 "1월 3일" 같은 경우는 다음 해로 넘긴다.
    if (dayIndexOf(found) - kstDayIndex(refMs) < -180) {
      const next = { y: ref.y + 1, m: month, d: day };
      if (!isRealDate(next)) return { day: ref, pinned: false };
      found = next;
    }
    return { day: found, pinned: true };
  }
  if (text.includes('모레')) return { day: dayFromIndex(kstDayIndex(refMs) + 2), pinned: true };
  if (text.includes('내일') || text.includes('명일')) return { day: dayFromIndex(kstDayIndex(refMs) + 1), pinned: true };
  return { day: dayFromIndex(kstDayIndex(refMs)), pinned: false };
}

function isRealDate(day) {
  const probe = new Date(Date.UTC(day.y, day.m - 1, day.d));
  return probe.getUTCFullYear() === day.y && probe.getUTCMonth() + 1 === day.m && probe.getUTCDate() === day.d;
}

/** 글 본문에서 방송 시작 시각을 뽑는다. 실패하면 null(=작성 시각을 쓰라는 뜻). */
function resolveStart(text, refMs) {
  const times = parseTimeMatches(text);
  if (!times.length) return null;
  const explicit = times.filter((t) => t.explicit);
  const pick = (explicit.length ? explicit : times)[0];
  const hour0 = pick.hour;
  const minute = pick.minute;
  const mark = pick.mark;
  const { day, pinned } = resolveDate(text, refMs);

  const at = (target, h) => makeKst(target.y, target.m, target.d, h, minute);

  if (mark !== null) {
    let hours;
    if (PM_MARKS.includes(mark)) {
      hours = [mark === '밤' && hour0 === 12 ? 0 : hour0 === 12 ? 12 : hour0 + 12];
    } else {
      hours = [hour0 === 12 ? 0 : hour0];
    }
    let start = at(day, hours[0]);
    // 자정 무렵 글의 "새벽 1시", "밤 12시" 는 다음 날로 넘긴다.
    if (start < refMs - 2 * 3600 * 1000 && (mark === '새벽' || mark === '밤')) {
      start = at(dayFromIndex(dayIndexOf(day) + 1), hours[0]);
    }
    return start;
  }

  // 표기가 없으면 그 날과 다음날의 오전/오후 후보 중 지금과 가장 가까운 다음 시각을 고른다.
  const base = dayIndexOf(day);
  let hours;
  if (hour0 > 12) hours = [hour0];
  else if (base > kstDayIndex(refMs) && hour0 < 12) hours = [hour0 + 12];
  else hours = hour0 < 12 ? [hour0, hour0 + 12] : [hour0];

  const dayIdx = pinned ? [base] : [base, base + 1];
  const candidates = [];
  for (const idx of dayIdx) {
    for (const h of hours) {
      if (h < 0 || h > 23) continue;
      const d = dayFromIndex(idx);
      candidates.push(makeKst(d.y, d.m, d.d, h, minute));
    }
  }
  if (!candidates.length) return null;
  const upcoming = candidates.filter((c) => c >= refMs - 2 * 3600 * 1000);
  if (upcoming.length) return Math.min(...upcoming);
  return candidates.reduce((best, c) => (Math.abs(c - refMs) < Math.abs(best - refMs) ? c : best), candidates[0]);
}

// ---------------------------------------------------------------- 분류
function isCancel(text) {
  const flat = text.replace(/ /g, '');
  if (CANCEL_KEYWORDS.some((kw) => flat.includes(kw))) return true;
  return flat.includes('방송') && (flat.includes('취소') || flat.includes('연기'));
}

function looksLikePlan(text) {
  const flat = text.replace(/ /g, '');
  return PLAN_KEYWORDS.some((kw) => flat.includes(kw.replace(/ /g, '')));
}

function nameInText(text, members) {
  for (const member of members) {
    if (member && text.includes(member)) return member;
  }
  for (const member of members) {
    const short = member.split(' ').pop();
    if (!short) continue;
    const re = new RegExp('(?<![가-힣])' + short.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![가-힣])');
    if (re.test(text)) return member;
  }
  return '스텔라이브';
}

/** 제목만으로는 무엇인지 알기 어려운 글("오늘은!!")에 방송 예고임을 붙여 준다. */
function scheduleTitle(subject) {
  if (subject.includes('방송') || parseTimeMatches(subject).length) return subject;
  return subject + ' · 방송 예정';
}

/** 휴방 글은 제목에 휴방임을 붙여 목록에서 뜻이 통하게 한다. */
function cancelTitle(subject) {
  const flat = subject.replace(/ /g, '');
  if (['휴방', '결방', '방송취소', '방송없'].some((kw) => flat.includes(kw))) return subject;
  return '휴방 · ' + subject;
}

function articleToRecord(article, menuId, member, members, readable, body, writtenMs) {
  const subject = cleanTitle(article.subject || '');
  const text = subject + '\n' + body;
  const url = ARTICLE_URL + parseInt(article.articleId, 10);
  const name = member || nameInText(text, members);
  // 사이트의 '공식 공지' 칸은 공지사항 게시판 글만 싣는다.
  const official = menuId === NOTICE_MENU;

  if (menuId === NOTICE_MENU) {
    return {
      kind: 'notice',
      official,
      name,
      title: subject,
      start: kstIso(writtenMs),
      minutes: null,
      category: isCancel(text) ? '방송 취소' : '일반',
      url,
    };
  }

  let start = resolveStart(text, writtenMs);
  if (start !== null && start - writtenMs > 7 * DAY_MS) start = writtenMs; // 날짜를 잘못 읽은 경우

  // "오늘 6시 방송, 25일은 휴방" 처럼 한 글에 둘 다 있는 경우가 있어
  // 제목이 휴방을 말하거나 방송 시각을 못 찾을 때만 취소 소식으로 본다.
  const cancel = isCancel(subject) || (isCancel(body) && start === null);
  if (cancel) {
    return {
      kind: 'notice',
      official,
      name,
      title: cancelTitle(subject),
      start: kstIso(writtenMs),
      minutes: null,
      category: '방송 취소',
      url,
    };
  }

  if (!readable) {
    // 회원 공개 글은 본문을 볼 수 없다. 제목만으로 방송 예고임이 분명할 때만 남긴다.
    const flat = subject.replace(/ /g, '');
    if (start === null && !TODAY_KEYWORDS.some((kw) => flat.includes(kw))) return null;
  }

  if (start === null && !looksLikePlan(text)) return null;
  if (start === null) start = writtenMs;
  return {
    kind: 'schedule',
    official,
    name,
    title: scheduleTitle(subject),
    start: kstIso(start),
    minutes: null,
    url,
  };
}

// ---------------------------------------------------------------- 레코드 정리
function recordStart(record) {
  return parseIso(record && record.start);
}

function freshRecords(records, nowMs) {
  const out = [];
  for (const record of records) {
    if (!record) continue;
    const start = recordStart(record);
    if (start === null) continue;
    if (record.kind === 'schedule') {
      if (start >= nowMs - RETENTION_SCHEDULE_HOURS * 3600 * 1000) out.push(record);
    } else if (start >= nowMs - RETENTION_NOTICE_DAYS * DAY_MS) {
      out.push(record);
    }
  }
  return out;
}

function titleTokens(title) {
  return new Set(String(title || '').match(/[가-힣]{3,}/g) || []);
}

function isSameEvent(record, other) {
  const start = recordStart(record);
  const otherStart = recordStart(other);
  if (start === null || otherStart === null) return false;
  if (record.kind !== other.kind) return false;
  if (record.name !== other.name) return false;
  const gap = Math.abs(start - otherStart);
  if (record.kind === 'schedule') return gap <= 1800 * 1000;
  if (gap > 2 * DAY_MS) return false;
  const shared = [...titleTokens(record.title)].filter((t) => titleTokens(other.title).has(t));
  return shared.length >= 2;
}

/** 기존 레코드를 남기고 중복을 덜어낸 뒤 최신순으로 자른다(update_daily.py 의 merge_records). */
function mergeRecords(existing, fromCache, pinned) {
  const kept = [];
  const seen = new Set();
  const keyOf = (r) => r.url + '|' + (r.start || '');
  for (const record of existing) {
    if (!record || !record.url) continue;
    const key = keyOf(record);
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(record);
  }
  for (const record of fromCache) {
    if (!record || !record.url) continue;
    const key = keyOf(record);
    if (seen.has(key)) continue;
    if (kept.some((other) => isSameEvent(record, other))) continue;
    seen.add(key);
    kept.push(record);
  }
  for (const record of pinned || []) {
    if (!record || !record.url) continue;
    const key = keyOf(record);
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(record);
  }

  const order = (r) => {
    const t = recordStart(r);
    return t === null ? -Infinity : t;
  };
  const records = kept.slice().sort((a, b) => order(b) - order(a));
  if (records.length <= MAX_RECORDS) return records;
  const pinnedKeys = new Set((pinned || []).map(keyOf));
  const locked = records.filter((r) => pinnedKeys.has(keyOf(r)));
  const rest = records.filter((r) => !pinnedKeys.has(keyOf(r)));
  return locked.concat(rest.slice(0, Math.max(0, MAX_RECORDS - locked.length))).sort((a, b) => order(b) - order(a));
}

// ---------------------------------------------------------------- 수집
function loadBundled(loader, relPath) {
  // 배포본에 data/*.json 이 함께 번들된다(정적 require 로 추적됨). require 경로가 변수면
  // Vercel 의 파일 추적이 놓치므로, 호출하는 쪽에서 리터럴 require 를 넘긴다.
  try {
    return loader();
  } catch (err) {
    const fs = require('fs');
    const path = require('path');
    const raw = fs.readFileSync(path.join(process.cwd(), relPath), 'utf8');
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
          Referer: 'https://cafe.naver.com/stellive',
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
          } catch (parseErr) {
            reject(parseErr);
          }
        });
        res.on('error', reject);
      }
    );
    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  async function run() {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await worker(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}

async function fetchArticles(menuId) {
  const data = await fetchJson(LIST_API + menuId + LIST_API_TAIL, LIST_TIMEOUT_MS);
  const result = ((data && data.message) || {}).result || {};
  return Array.isArray(result.articleList) ? result.articleList : [];
}

/** 본문 텍스트. 회원 공개 글은 401 이므로 { readable: false, body: '' }. 실패하면 null. */
async function fetchBody(articleId, timeoutMs) {
  try {
    const data = await fetchJson(ARTICLE_API + articleId, timeoutMs);
    const article = (((data || {}).result || {}).article) || {};
    return { readable: true, body: cleanText(article.contentHtml || '') };
  } catch (err) {
    if (err && (err.statusCode === 401 || err.statusCode === 403)) return { readable: false, body: '' };
    return null;
  }
}

function articleIdOfUrl(url) {
  const match = /[?&]articleid=(\d+)/.exec(String(url || ''));
  return match ? match[1] : null;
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

  const startedAt = Date.now();
  const nowMs = startedAt;

  let existing = [];
  let cache = {};
  let members = [];
  try {
    const daily = loadBundled(() => require('../data/daily.json'), 'data/daily.json');
    if (daily && Array.isArray(daily.records)) existing = daily.records;
  } catch (err) {
    console.warn('warn: data/daily.json 없음 — %s', err && err.message);
  }
  try {
    const cacheDoc = loadBundled(() => require('../data/daily-cache.json'), 'data/daily-cache.json');
    if (cacheDoc && cacheDoc.articles && typeof cacheDoc.articles === 'object') cache = cacheDoc.articles;
  } catch (err) {
    console.warn('warn: data/daily-cache.json 없음 — %s', err && err.message);
  }
  try {
    const list = loadBundled(() => require('../data/members.json'), 'data/members.json');
    if (Array.isArray(list)) members = list.map((m) => m && m.name).filter(Boolean);
  } catch (err) {
    console.warn('warn: data/members.json 없음 — %s', err && err.message);
  }

  // 이미 daily.json 에 실린 글은 다시 판정하지 않는다(카페 요청 절약).
  const knownArticleIds = new Set();
  for (const record of existing) {
    const id = articleIdOfUrl(record && record.url);
    if (id) knownArticleIds.add(id);
  }

  const menus = [NOTICE_MENU].concat(Object.values(MEMBER_MENUS));
  const lists = await mapLimit(menus, LIST_CONCURRENCY, async (menuId) => {
    try {
      return { menuId, articles: await fetchArticles(menuId) };
    } catch (err) {
      console.warn('warn: 게시판 %s 목록 실패 — %s', menuId, err && err.message);
      return { menuId, articles: [], failed: true };
    }
  });

  const okMenus = lists.filter((row) => !row.failed).length;
  const horizon = nowMs - MAX_AGE_DAYS * DAY_MS;
  const queue = [];
  for (const row of lists) {
    for (const article of row.articles) {
      const stamp = Number(article && article.writeDateTimestamp);
      if (!stamp) continue;
      const writtenMs = stamp; // ms epoch
      if (writtenMs < horizon) continue;
      const key = String(article.articleId || '');
      if (!key || cache[key] || knownArticleIds.has(key)) continue;
      queue.push({ menuId: row.menuId, article, key, writtenMs });
    }
  }
  queue.sort((a, b) => b.writtenMs - a.writtenMs); // 최근 글부터 판정
  const budget = queue.slice(0, MAX_BODY_PER_RUN);

  const judged = [];
  await mapLimit(budget, BODY_CONCURRENCY, async (item) => {
    const remaining = SOFT_DEADLINE_MS - (Date.now() - startedAt);
    const timeout = Math.max(800, Math.min(BODY_TIMEOUT_MS, remaining));
    const read = await fetchBody(parseInt(item.key, 10), timeout);
    // 본문 요청 자체가 실패(타임아웃·5xx)하면 이 글은 이번에 건너뛰고 다음 요청에서 다시 시도한다.
    // 401·403(회원 공개 글)만 제목만으로 판정한다.
    if (!read) return;
    const readable = read.readable;
    const body = read.body;
    const member = Object.keys(MEMBER_MENUS).find((name) => MEMBER_MENUS[name] === item.menuId) || null;
    try {
      const record = articleToRecord(item.article, item.menuId, member, members, readable, body, item.writtenMs);
      judged.push({ writtenMs: item.writtenMs, key: item.key, record: record || null });
    } catch (err) {
      console.warn('warn: 글 %s 판정 실패 — %s', item.key, err && err.message);
    }
  });

  // 같은 방송을 두 번 알린 글은 먼저 올라온 글을 남긴다(스냅샷과 같은 결과가 나오도록 작성 순으로 정렬).
  judged.sort((a, b) => a.writtenMs - b.writtenMs || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const fresh = judged.map((row) => row.record).filter(Boolean);

  // 캐시에 남은 판정 + 이번에 새로 판정한 글 → 보존 기간 지난 것은 걷어낸다.
  const cachedRecords = [];
  for (const key of Object.keys(cache)) {
    const entry = cache[key];
    if (entry && entry.record) cachedRecords.push(entry.record);
  }
  const generated = freshRecords(cachedRecords.concat(fresh), nowMs);
  const records = mergeRecords(existing, generated, PINNED_NOTICES);

  const payload = JSON.stringify({ records, updatedAt: kstIso(nowMs) });
  res.statusCode = 200;
  if (okMenus === 0) {
    // 카페 응답을 하나도 못 받았으면 스냅샷만 나간 값이므로 캐시에 담지 않고 다음에 다시 시도한다.
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.setHeader('X-Daily-Source', 'snapshot-only');
  } else {
    res.setHeader('Cache-Control', 'public, s-maxage=30, stale-while-revalidate=60');
    res.setHeader('X-Daily-Source', 'cafe');
  }
  res.setHeader('X-Daily-Count', String(records.length));
  res.end(payload);
};
