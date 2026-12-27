# 스텔라 온에어 (Stellive On Air)

스텔라이브 14명 멤버의 치지직 방송 현황·다시보기·공식 일정을 한 화면에 모은 **비공식 팬 사이트**입니다.
원본 사이트(`stellive-onair-desk.cosmicsmile19.chatgpt.site`)의 디자인과 기능을 그대로 옮겨 GitHub Pages에서 돌아가도록 다시 구성했습니다.

- 사이트: https://2019kkq.github.io/stellive-onair/
- 원본: https://stellive-onair-desk.cosmicsmile19.chatgpt.site

## 구성

| 경로 | 내용 |
| --- | --- |
| `index.html` | 사이트 전체(HTML/CSS/JS 한 파일). 모든 경로는 상대 경로(`./art`, `./data`)입니다. |
| `art/` | 아바타 14종, 멤버별 배너 14종, `fanfare-bg`(배경·전체 배너 일러스트)·`orbit`·`stellamode`·`christmas-2026`·`ensemble`·`gallery` 등 이미지 40개 |
| `data/members.json` | 멤버 14명의 이름·치지직 채널 ID·슬러그·기수·공식 유튜브·유튜브 채널 ID(`youtubeId`)·X 주소 |
| `data/live.json` | 방송 상태 스냅샷(상태·방송 제목·시작 시각·카테고리, 방송 중이면 방송 화면 썸네일) + `updatedAt` |
| `data/videos.json` | 멤버별 최근 다시보기 기록(썸네일·길이·링크) |
| `data/youtube.json` | 멤버 14명과 공식 채널의 최신 유튜브 영상·쇼츠·커버곡(썸네일·게시 시각·조회수·종류) + `updatedAt` |
| `data/daily.json` | 공식 공지·방송 일정 기록 + `updatedAt` (카페에서 자동 수집, 공지사항 글은 `official: true`, 시각을 못 읽은 일정은 `timeUnknown: true`) |
| `data/news.json` | 뉴스 탭 타임라인 + `updatedAt` (공식 뉴스 `stellive.me/news`, 카페 공지사항 `menuid=130`, 공식 유튜브·멤버 커버곡. 같은 소식은 카드 하나로 묶고 `sources`·`ids`·`links` 로 출처를 모두 남김. 유튜브 출처가 있는 카드에는 조회수 `views`. 최근 30일·최대 60건) |
| `data/daily-cache.json` | 자동 수집이 확인한 카페 글의 판정 캐시(판정에 쓴 제목·본문과 `ruleVersion` 포함, 같은 글을 다시 읽지 않도록) |
| `scripts/update_live.py` | 치지직에서 방송 상태를 받아 `data/live.json` 갱신 |
| `scripts/update_videos.py` | 새 다시보기만 `data/videos.json`에 추가 |
| `scripts/update_youtube.py` | 멤버 14명·공식 채널의 유튜브 RSS를 읽어 `data/youtube.json` 갱신 |
| `scripts/update_daily.py` | 네이버 카페(공지사항·멤버 게시판)에서 공지와 방송 일정을 모아 `data/daily.json` 갱신 |
| `scripts/update_news.py` | 공식 뉴스·카페 공지·유튜브(공식 채널 소식·멤버 커버곡)를 모아 `data/news.json` 갱신 (`update_daily.py` 가 같은 실행에서 함께 돌림) |
| `scripts/actions/update-data.yml` | 위 스크립트를 10분마다 실행하는 워크플로. **아래 설명대로 한 번 옮겨 붙여야 동작합니다.** |
| `api/live.js` | Vercel 서버리스 함수. `GET /api/live` 로 14명 방송 상태를 그때그때 치지직에서 직접 조회 |
| `api/daily.js` | Vercel 서버리스 함수. `GET /api/daily` 로 카페 공지사항·멤버 게시판을 그때그때 직접 조회해 `data/daily.json` 과 같은 구조로 응답 |
| `api/videos.js` | Vercel 서버리스 함수. `GET /api/videos` 로 14명 최근 다시보기를 그때그때 치지직에서 조회해 `data/videos.json` 과 같은 구조로 응답 |
| `api/youtube.js` | Vercel 서버리스 함수. `GET /api/youtube` 로 멤버 14명·공식 채널의 유튜브 RSS를 병렬로 읽어 `data/youtube.json` 과 같은 구조로 응답 |
| `api/news.js` | Vercel 서버리스 함수. `GET /api/news` 로 공식 뉴스·카페 공지·유튜브를 직접 읽어 `data/news.json` 과 같은 구조로 응답 (CDN 60초 캐시) |
| `vercel.json` | 위 다섯 함수를 서울 리전(`icn1`)에서 실행하도록 지정 |

## 데이터가 갱신되는 방식

GitHub Pages는 정적 호스팅이라 브라우저가 치지직 API를 직접 부를 수 없습니다.
치지직은 `Origin` 헤더가 붙은 교차 출처 요청을 403으로 막고 `Access-Control-Allow-Origin`도 주지 않습니다.
그래서 수집은 **GitHub Actions(서버 측)** 가 맡습니다.

### 한 번만 해두면 되는 설정

1. 저장소 → **Settings → Pages → Build and deployment**
   - Source: **Deploy from a branch** / Branch: **main** / 폴더: **/ (root)** → Save
2. 자동 갱신을 켜려면 `.github/workflows/update-data.yml` 파일을 사이트에서 만들어야 합니다.
   `scripts/actions/update-data.yml` 내용을 복사해 같은 경로로 저장하면 10분마다 아래 작업이 돕니다.
   (Pickle의 GitHub 연결에는 `workflows` 권한이 없어 이 파일만은 직접 올릴 수 없습니다.)

### 워크플로가 하는 일

- 10분마다 `scripts/update_live.py` — 치지직 방송 상태를 받아 `data/live.json` 갱신
- 매시 정각대에 `scripts/update_videos.py` — 새 다시보기를 `data/videos.json`에 추가
- 한 시간에 한 번 `scripts/update_youtube.py` — 멤버·공식 채널의 유튜브 RSS를 읽어 `data/youtube.json` 갱신
- 매 실행마다 `scripts/update_daily.py` — 네이버 카페 `공지사항`과 멤버 게시판에서 공지·방송 일정을 모아 `data/daily.json` 갱신
- 매 실행마다 `scripts/update_news.py` (`update_daily.py` 가 함께 실행) — 공식 뉴스·카페 공지·유튜브 소식을 모아 `data/news.json` 갱신 (GitHub Pages 는 워크플로 주기인 5분만큼 늦을 수 있음)
- 내용이 바뀔 때만 커밋하므로 커밋 기록이 과도하게 쌓이지 않습니다.

사이트는 열려 있는 동안 `data/live.json`을 1분마다 다시 읽고, 화면에 `치지직 상태 M/D HH:MM 기준`이라고 스냅샷 시각을 표시합니다.
워크플로가 멈추면 이 시각이 그대로 남아 있어 데이터가 얼마나 오래된 것인지 바로 알 수 있습니다.

워크플로를 켜지 않아도 사이트는 마지막으로 커밋된 스냅샷으로 정상 동작합니다.
이때 최신 상태가 필요하면 같은 스크립트를 로컬에서 한 번 돌리고 커밋하면 됩니다:

```bash
python3 scripts/update_live.py && git commit -am "방송 상태 갱신" && git push
```

## Vercel 배포 (실시간)

Vercel 주소 `https://stellive-onair-rosy.vercel.app` 에서는 `api/live.js` 가 서버리스 함수로 돌아
`GET /api/live` 요청마다 14개 채널의 `live-detail` 을 병렬로 조회합니다.
응답은 `data/live.json` 과 똑같은 구조(`updatedAt` + `channels`)이고 `Cache-Control: no-store` 라서,
사이트에서 새로고침을 누르거나 화면으로 돌아오면 1초 안에 최신 상태로 바뀝니다.
방송 중인 채널에는 `thumbnail`(방송 화면, `liveImageUrl`의 `{type}`을 `480`으로 바꾼 주소)이 들어가고,
오프라인 채널에는 이 필드가 없습니다.
`thumbnail`은 `liveImageUrl`이 비어 있으면 `defaultThumbnailImageUrl`로 대신합니다.

`index.html` 은 `./api/live` 를 먼저 시도하고, 없거나 실패하면(예: GitHub Pages) `./data/live.json` 으로 조용히 대체합니다.
그래서 두 주소 모두에서 사이트가 그대로 동작합니다.

`api/daily.js` 는 같은 방식으로 카페 공지·예정 방송을 실시간으로 가져옵니다.
`GET /api/daily` 요청마다 공지사항(`130`)과 멤버 게시판 14곳의 목록을 병렬로 읽고,
아직 판정하지 않은 글만 본문을 확인해 `scripts/update_daily.py` 와 같은 규칙·같은 JSON(`records` + `updatedAt`)으로 돌려줍니다.
카페 부담을 줄이려고 응답은 CDN 에 30초만 담아 두고(`s-maxage=30, stale-while-revalidate=60`),
요청 한 번에 본문을 확인하는 글은 20건까지로 제한합니다. 일부 게시판이 실패해도 나머지로 응답하고,
전부 실패하면 마지막 스냅샷만 `no-store` 로 돌려줍니다.
`index.html` 은 `./api/daily` 를 먼저 시도하고, 없거나 실패하면 `./data/daily.json` 으로 조용히 대체합니다.

`api/videos.js` 는 다시보기를 실시간으로 가져옵니다. `GET /api/videos` 요청마다 14개 채널의
최근 다시보기 20개(`videoType=REPLAY`)를 병렬로 조회하고, 함께 번들된 `data/videos.json` 과
`videoNo` 기준으로 합쳐 멤버당 최대 60개를 최신순으로 돌려줍니다. 그래서 일부 채널이 실패해도
그 멤버는 저장된 기록을 그대로 쓰고, 최근 20개 밖으로 밀린 옛 다시보기도 남습니다.
응답은 `data/videos.json` 과 같은 구조(`{ [채널 id]: [...] }`)이고, CDN 에 60초만 담아 둡니다
(`s-maxage=60, stale-while-revalidate=120`). 전 채널이 실패하면 스냅샷만 `no-store` 로 돌려줍니다.
`index.html` 은 `./api/videos` 를 먼저 시도하고, 없거나 실패하면 `./data/videos.json` 으로 조용히 대체합니다.

`api/youtube.js` 는 유튜브·커버곡을 실시간으로 가져옵니다. `GET /api/youtube` 요청마다 멤버 14명과
공식 채널(`UC2b4WRE5BZ6SIUWBeJU8rwg`)의 공개 RSS(`feeds/videos.xml?channel_id=…`)를 병렬로 읽어
채널마다 최신 15개(영상·쇼츠·커버곡)를 돌려줍니다. API 키도 로그인도 필요 없습니다.
응답은 `data/youtube.json` 과 같은 구조(`updatedAt` + `channels: { 슬러그: { name, channelId, videos } }`)이고,
CDN 에 5분만 담아 둡니다(`s-maxage=300, stale-while-revalidate=600`). 한 채널이 실패해도 나머지로 응답하고
그 채널은 번들된 스냅샷을 씁니다. 전부 실패하면 스냅샷만 `no-store` 로 돌려줍니다.
`index.html` 은 `./api/youtube` 를 먼저 시도하고, 없거나 실패하면 `./data/youtube.json` 으로 조용히 대체합니다.

`api/news.js` 는 뉴스 탭의 소식을 실시간으로 가져옵니다. `GET /api/news` 요청마다 공식 뉴스(`stellive.me/news`),
네이버 카페 공지사항(`menuid=130`, 로그인 없이 읽히는 공개 목록), 유튜브 RSS 15채널(공식 채널의 소식성 영상 + 멤버 커버곡)을
병렬로 읽어 한 타임라인으로 합칩니다. 방송 예고·휴방 같은 일상 글과 `[스텔라 핫클립]`·쇼츠는 뺍니다. 최근 30일·최신순 최대 60건.
응답은 `data/news.json` 과 같은 구조(`updatedAt` + `items`)이고, 새 소식이 올라오자마자 뜨도록 CDN 에 60초만 담아 둡니다
(`s-maxage=60, stale-while-revalidate=120`). 사이트는 열려 있는 동안 1분마다 `/api/news` 를 조용히 다시 불러 새 항목만
끼워 넣고, 새 항목에는 `새 소식` 표시를 답니다(이미 본 항목 id 는 `localStorage.stellaNewsSeen` 에 기록).
카페 공지사항은 한 쪽당 20건이라 최근 30일 치가 나올 때까지 최대 3쪽을 넘겨 읽습니다.
소스를 한 번이라도 읽으면 그 소스 항목은 이번에 읽은 목록으로 통째로 바꾸므로, 원본에서 글이 내려가거나 삭제되면
다음 갱신부터 뉴스 탭에서도 사라집니다. 다만 오류·차단으로 그 소스를 못 읽은 때에만 저장해 둔 목록을 유지합니다.
X(`@StelLive_kr`)는 로그인 없이 읽히는 공개 경로가 모두 막혀(공식 신디케이션 429·빈 응답, 미러 410/451/403) 소스에서 뺐습니다.

### 뉴스 묶기 규칙 (공식 뉴스·카페 공지·유튜브의 같은 소식은 카드 하나로)

`scripts/update_news.py` 와 `api/news.js` 에 같은 규칙이 들어 있고(테스트: `scripts/tests/test_news_merge.py`·`test_news_merge.js`, 케이스: `news_merge_cases.json`), 두 결과는 같아야 합니다.
출처가 다르면서 같은 소식을 다루는 항목을 찾아 카드 하나로 묶습니다. 카드에는 한 출처의 항목을 하나씩만 넣습니다(출처 배지와 링크가 1:1).

- 같은 URL(유튜브 주소는 영상 ID 로 맞춰 비교) → 묶음
- 제목이 정규화할 때까지 같음 · 제목이 비슷함(문자 2개 묶음 유사도 0.72 이상 또는 포함 0.75 이상) → 3일 안이면 묶음
- 흔한 말(`스텔라이브`, `안내`, `공개`, `발매`, `콘서트` 등)을 뺀 핵심 낱말을 2개 이상 함께 씀 → 1시간 안이면 묶음 (예: `OUR LITTLE CHRISTMAS` 콘서트 다시보기 카페 공지 + 유튜브 영상)
- 뚜렷한 핵심 낱말 1개를 함께 씀(긴 라틴 낱말·긴 한글 낱말) → 30분 안이면 묶음 (예: `FANFARE!` MV 공개 공지 + `STELLIVE - FANFARE! [Official MV]`)
- 확실한 짝부터 차례로 이어 붙이고, 이미 같은 출처가 들어 있는 카드끼리는 합치지 않음 (예: 카페에 같은 제목으로 올라온 '발매 예고'와 '발매' 공지가 서로 다른 공식 뉴스 두 개를 한 카드로 섞지 않음)

카드 모양: `id`(대표 항목 id — 공식 뉴스 → 카페 → 유튜브 순), `source`(대표 출처), `sources`(묶인 출처 목록, 필터가 이 배열을 봄),
`ids`(묶인 항목 id 전부 — `새 소식` 판정용), `title`·`url`(대표), `start`(시각을 아는 항목 중 가장 이른 때, 다 모르면 날짜만), `thumbnail`(유튜브 썸네일이 있으면 유지),
`links`(출처마다 누를 수 있는 원문 링크 — 다음 갱신 때 출처별 항목을 되살릴 때도 이 링크를 쓴다).
원본에서 한 출처가 삭제되면 그 링크만 빠지고 나머지 출처 카드는 남으며, 모든 출처가 삭제되면 카드가 사라집니다.

### 글 판정 규칙

카페 글을 `휴방`(=`kind: notice`, `category: 휴방`) · `방송 예고`(=`kind: schedule`) · 버림 셋 중 하나로 나눕니다.
같은 규칙이 `scripts/update_daily.py` 와 `api/daily.js` 두 곳에 들어 있고, 두 곳의 결과가 같아야 합니다.

- **휴방**: 제목이 휴방·결방을 말하거나, 본문이 오늘 방송을 쉰다고 하면서 방송 시각이 없을 때.
  `휴바앙`·`휴배앵`·`휴바아앙`처럼 모음을 늘여 쓴 말투도 판정 전에 `휴방`으로 되돌려 같은 규칙으로 본다.
  지난 날의 휴방을 되짚는 말(`목요일이 휴방이였어요`)이나 다른 날로 범위를 좁힌 말(`내일은 휴방`)은
  오늘의 휴방이 아니고(단 `어제 말씀드렸던것처럼 오늘은 휴방`처럼 오늘을 가리키면 오늘의 휴방),
  같은 글이 `금요일 방송은 있습니닷`처럼 방송이 있다고 하면 휴방 글이 아닙니다.
- **방송 예고**: 시각을 찾았을 때는 `방송`류 낱말이나 `만나요`·`올게요` 같은 앞으로의 말이 함께 있어야 하고,
  시각이 없을 때는 제목이 `오늘`·`일정`을 말하거나 본문이 방송과 만나자는 말을 함께 할 때만 작성 시각으로 싣습니다.
  `오늘`·`이따`만 있는 일상 글, 지난 방송을 되짚는 일기·후기 글(`다녀와서`, `봤어요`)은 넣지 않습니다.
  본문에서 시각을 읽지 못해(회원 공개 글 401 포함) 글 작성 시각을 대신 쓴 일정에는 `timeUnknown: true` 를 붙입니다.
  사이트는 이런 일정을 그 시각이 지나도 오늘(KST) 밤까지 `방송 예정`에 남기고, 시간 대신 `오늘 예정 · 시간 미정`으로 적습니다.
  그 멤버가 이미 치지직에서 방송 중이거나 날짜가 바뀌면 목록에서 빠집니다.
- **버림**: 위에 해당하지 않는 일상·후기·구인 글.

판정 규칙을 바꾸면 `scripts/update_daily.py` 의 `RULE_VERSION` 과 `api/daily.js` 의 `RULE_VERSION` 을 같이 올립니다.
`data/daily-cache.json` 에는 판정에 쓴 제목·본문도 함께 남기므로, 버전이 다르면 카페를 다시 부르지 않고
저장된 글로 판정만 다시 합니다(`python3 scripts/update_daily.py --rejudge`).

### 판정 테스트

```bash
python3 scripts/tests/test_judge.py    # Python 쪽 판정
node scripts/tests/test_judge.js       # api/daily.js 판정
```

두 테스트는 같은 `scripts/tests/judge_cases.json` 을 읽습니다. 실제 카페 글과 오분류 사례가 들어 있고,
`--json` 으로 넘기면 결과를 JSON 으로 찍어 서로 맞춰 볼 수 있습니다.

    python3 scripts/tests/test_judge.py --json > /tmp/py.json
    node scripts/tests/test_judge.js --json > /tmp/js.json

## 로컬에서 보기

```bash
python3 -m http.server 8000   # 이 폴더에서 실행 후 http://localhost:8000
```

## 고친 것 (원본 대비)

- `/art/...`, `/api/...` 루트 절대 경로 → 프로젝트 하위 경로에서도 동작하는 상대 경로
- `/favicon.ico` 404 → 인라인 SVG 파비콘
- 배경 일러스트 위에 얹히던 안내문·푸터 글자 대비 개선(반투명 판)
- 배경 그림을 스텔라이브 공식 크리스마스 일러스트 〈Our Little Christmas〉(`art/christmas-2026.webp`, 2026-12-01)로 교체. 바닥글에 원본 공지 링크 추가
- 다시보기 썸네일이 없을 때만 안내 문구 표시(원본은 항상 표시)
- 방송 기록 280여 건을 한 번에 그리던 것을 최신 40건만 표시하고, 목록 아래에 치지직에서 더 보기 링크를 둠(검색·멤버 필터는 전체 기록 대상)
- 치지직·원본 사이트 API 의존 제거 — 모든 데이터가 저장소 안에 있음
- 공식 공지 칸은 `공지사항` 게시판의 스텔라이브 공식 글만 보여 줌(멤버 휴방·방송 예고 글은 넣지 않아 `전체 / 공식 / 휴방` 필터를 걷어냄). 수집기는 `official` 표시를 함께 남긴다
- 멤버 카드에 공식 유튜브·X 바로가기 버튼 추가(주소는 스텔라이브 공식 프로필에서 확인)
- 방송 중인 멤버 카드에 치지직 카테고리 태그 추가(게임명·저스트 채팅). `scripts/update_live.py`가 `live-detail`의 `liveCategoryValue`를 `category`로 저장하고, 빈 값이면 표시하지 않음
- 방송 중인 카드에 16:9 실시간 방송 화면(썸네일) 표시. `scripts/update_live.py`·`api/live.js`가 `live-detail`의 `liveImageUrl`(`{type}`→`480`)을 `thumbnail`로 방송 중일 때만 남긴다. 그림 주소가 만료돼 열리지 않으면 그림 영역만 감추고 카드 정보는 그대로 둔다
- 상단 바에 라이트/다크 모드 전환 버튼 추가. 선택은 `localStorage`(`stellaMode`)에 저장되고, 배경 막·카드·패널·입력창·필터·파스텔 플랫폼 버튼·기수 배지까지 다크 팔레트로 맞춤
- 멤버 배너 그림 10명(유니·후야·히나·마시로·리제·타비·시부키·린·나나·리코)을 pixiewall.com의 4K/5K 일러스트로 교체(가로 1440×810 webp). 4기생 4명(토아·랑·히요리·메리)은 pixiewall에 단독 그림이 없어 기존 그림 유지
- 시즈키 토아 배너를 제육감(COVER) 영상 썸네일(1280×720 webp)로 교체하고 ‘원본 작품’ 링크를 그 유튜브 영상으로 변경. 배너 이미지 주소에 버전 값을 붙여 브라우저 캐시를 비움
- 코가네 랑 배너를 데뷔 방송 썸네일(1280×720 webp)로 교체하고 ‘원본 작품’ 링크를 데뷔 방송 유튜브(`DKwAoyid-b0`)로 변경. 이미지 버전 값을 `?v=20261203c`로 올림
- 하나코 나나 배너를 pixiewall 커피잔 일러스트(3840×2160 원본을 1440×810 webp로 축소)로 교체하고 ‘원본 작품’ 링크를 해당 pixiewall 페이지로 변경. 이미지 버전 값을 `?v=20261203d`로 올림
- 토키노 메리 배너를 〈시간의 비, 최종전쟁〉(《時ノ雨、最終戦争》) 공식 영상 썸네일(1280×720 원본 그대로 webp, 품질 91)로 교체하고 ‘원본 작품’ 링크를 그 유튜브 영상(`2h-xow2kpDs`)으로 변경. 이미지 버전 값을 `?v=20261203e`로 올림
- 배너 테마 ‘스텔라이브 전체’의 그림을 사이트 배경과 같은 공식 크리스마스 일러스트(`art/christmas-2026.webp`, 1200×681)로 교체하고 배너 색을 따뜻한 밤톤(딥 `#241722`·글로우 `#e69b6b`)으로 맞춤. ‘원본 작품’ 링크는 바닥글과 같은 공식 공지(`stellive.me/news/16917`)로 연결하고 이미지 버전 값을 `?v=20261203f`로 올림
- 최애 멤버 고정: 멤버 카드의 별(★)을 누르면 `localStorage.stellaFavorites`에 저장되고, 방송 현황 맨 위 ‘최애 멤버’ 칸에 기수와 상관없이 모임(방송 중 먼저). 방송 일정은 최애 멤버 일정이 먼저 오고, 기록·일정 줄에는 ★ 표시가 붙음
- 유튜브 탭: 멤버별 필터·커버곡/쇼츠 필터·썸네일·업로드 시각(3시간 전)·조회수를 한 화면에. `api/youtube.js`와 `data/youtube.json`이 같은 구조라 Vercel·GitHub Pages 양쪽에서 같은 화면이 나옴
- 방송 기록 탭에 제목 검색(띄어쓰기로 여러 낱말)과 날짜 거름(전체/오늘/최근 7일/날짜 직접 고르기) 추가, 멤버 필터와 함께 걸러짐
- 방송 날짜가 하루 밀리던 판정 수정: 한 글에 `오늘`과 `내일`이 함께 있으면 시각에 가장 가까운 날짜 말을 그 방송의 날로 봄(히요리 2026-12-09 17:46 글 `수요일 ! !`이 12-10 21:00으로 잡혔다). `RULE_VERSION` 5
- **크리스마스 콘서트 D-day 띠(2026-12-15 추가)**: 머리글 바로 아래에 「STELLIVE : OUR LITTLE CHRISTMAS」(2026-12-20 19:00 · 무료 온라인 콘서트, 공식 치지직 `19756e03390de6b00dad0db88e0bb058`)까지 남은 시간을 `D-4` 필과 한 줄 시·분·초(`21:56:03`)로 보여 준다. 시작 시각(19:00)이 지나면 ‘지금 콘서트 중’, 22:00이 지나면 띠가 조용히 사라진다. 띠를 누르면 치지직으로 새 창 이동. 연보라·아이보리 파스텔에 트리 선화와 눈송이 점만 더해 겨울 분위기를 내고, 남은 시간은 `tabular-nums`로 폭을 고정해 1초마다 흔들리지 않는다. 좁은 화면(850px 이하)에서는 D-4·남은 시간·보기 링크가 아래 한 줄로 내려간다
- **바닥글 안내 정리(2026-12-16 추가)**: 바닥글 두 칸 아래에 「비공식 팬 사이트」·「비영리·무수익」·「저작권」 세 줄을 굵은 이름표와 함께 한 줄씩 두고 가는 구분선으로 나눔. 저작권 줄은 “이미지·이름 등 모든 저작권은 스텔라이브(Stellive)와 각 원저작권자에게 있음”을 밝힘. 13px, 라이트 6.6:1·다크 7.8:1 대비, `word-break: keep-all`로 낱말 가운데가 아니라 띄어쓰기에서 줄을 바꿈. 좁은 화면에서는 각 줄이 두어 줄로 접히고, 바닥글 끝에 4.25rem 여백을 두어 떠 있는 ‘↑’ 단추에 마지막 줄이 가리지 않음

- **뉴스 탭(2026-12-25 추가)**: 기존 네 탭 옆에 `뉴스` 탭을 더해 공식 뉴스(`stellive.me/news`)·카페 공지사항·공식 유튜브 소식·멤버 커버곡을 날짜별로 묶어 최신순 타임라인으로 보여 준다. 각 항목에 출처 배지·분류·멤버(유튜브)·시각, 제목을 누르면 원문이 새 창으로 열림. 처리 중 새로 들어온 항목에는 ‘새 소식’ 표시. 유튜브 출처가 있는 카드(묶인 카드 포함)에는 메타 줄에 `조회수 12.3만`·`조회수 4,022` 처럼 조회수를 작게 표시(2026-12-28 추가, 유튜브 RSS `media:statistics`). `api/news.js`(Vercel, CDN 60초)와 `data/news.json`(GitHub Pages, 워크플로 5분 주기) 중 먼저 되는 쪽을 씀. 상단 탭이 다섯 칸이 되어 모바일 그리드와 넓은 화면 머리글 간격을 조정함
- **뉴스 탭 제목·묶기(2026-12-25)**: 제목을 ‘스텔라이브 뉴스’로 바꿈. 공식 뉴스·카페 공지·유튜브에 나뉘어 올라온 같은 소식(콘서트 다시보기 카페 공지 + 유튜브 영상, `FANFARE!` MV 공개 공지 + 뮤직비디오, 콘서트 D-1 공지 3곳, 콘서트 INFO 영상 등)을 카드 하나로 묶음. 묶인 카드는 출처 배지가 모두 원문 링크(↗)가 되고, 썸네일·대표 제목을 유지하며, 필터(전체/공식 뉴스/카페/유튜브)는 `sources` 배열로 거른다. 원본에서 그 출처만 삭제되면 그 링크만 빠지고, 모두 삭제되면 카드도 사라짐
- **배경·전체 배너를 ‘FANFARE!’ 단체 일러스트로 교체(2026-12-28)**: 사이트 배경(기본 보기·공식 전체 보기·다크 모드)과 첫 화면 배너 ‘스텔라이브 전체’ 테마를 유과(`@Ugwa_chung`) 작가님의 「FANFARE!」 1~4기생 단체 일러스트 원본(`art/fanfare-bg.jpg`, 2000×1170)으로 바꿈. `art/christmas-2026.webp` 파일은 남겨 두고 사이트에서 참조만 새 그림으로 교체. 공식 전체 보기 좁은 화면 띠의 비율을 `2000 / 1170`으로 맞추고, 넓은 화면 위아래 그라데이션 경계를 `29.25vw`로 조정. ‘스텔라이브 전체’ 배너는 예전 크리스마스 그림의 검은 비네트를 가리던 `scale(1.07)` 확대를 빼고 원래 비율(`2000 / 1170`) 그대로 보여 줌. 배너 바탕색은 딥 `#3a1622`·글로우 `#eab36b`, 바닥글 ‘배경 일러스트 원본 (유과)’ 링크와 배너 ‘원본 작품’ 링크는 작가님 X 게시물(`x.com/Ugwa_chung/status/2134909711363510406`)로 연결하고 저작권 줄에 `©STELLIVE (FANFARE! 단체 · 유과 작가님)` 표기를 더함

## 저작권

멤버 일러스트·배너 이미지의 권리는 각 작가와 스텔라이브에 있습니다. 이 저장소는 팬 사이트 운영 목적의 사본이며, 원본 작가 표기는 사이트의 ‘원본 작품’ 링크로 연결됩니다.
