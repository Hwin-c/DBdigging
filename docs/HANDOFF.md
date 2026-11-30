# DBdigging 인수인계 (2026-11-30)

다음 작업자(사람·모델)는 이 문서와 `CLAUDE.md`를 먼저 읽는다. 둘이 어긋나면 `CLAUDE.md`가 기준.

## 1. 지금 상태

- 브랜치 사슬 (왼쪽이 아래, 각 브랜치는 앞 브랜치 위에 쌓임)
  - `main` (d8b562e) ← `feat/ux-1127` ← `feat/ux-1130` ← `feat/probe-1130` ← `feat/proxy-1130` ← `feat/site-1130`
- 브랜치별 한 일
  - `feat/ux-1127` (be9769a): 시작 화면 인기곡 예시, 따라가는 사람 한 줄, 카드의 만든 사람 줄, 집중 모드, 미리듣기 보강(ISRC 여러 개, iTunes 한영 제목)
  - `feat/ux-1130` (fc9d84c): 버전 다른 미리듣기 거르기, 색인에 길이·YouTube ID 추가, YouTube 대체 재생, 따라가는 사람 감쇠
  - `feat/probe-1130` (0465dbb): Spotify·Genius 가능성 점검 스크립트, 키 취급 규칙을 CLAUDE.md에 추가
  - `feat/proxy-1130` (fd12767): Spotify·Genius 중계 서버(`proxy/`, Vercel) 추가, CORS·Vary 수정
  - `feat/site-1130` (14eb8ab): 시작 화면 Spotify 검색, Genius 크레딧 합치기, Genius 인물 → MusicBrainz 연결(gl2), Spotify 위젯, 503 재시도
- 최신 커밋: `feat/site-1130` 14eb8ab (이 문서 커밋 직전)
- 미리보기(mvp 채널): https://db-digging--mvp-dmq0dy9t.web.app — `feat/site-1130` 빌드
- 운영: https://db-digging.web.app — 11/27 정적 색인 버전. 그 뒤 브랜치들은 아직 main 병합·운영 배포 안 함 (둘 다 사용자 확인 필요)
- 중계 서버: https://dbdigging-proxy.vercel.app — `nameEn`(b293d40)까지 배포됐는지 사용자에게 확인할 것

## 2. 구조

- 화면
  - `/?dig=<녹음 MBID>`: 스와이프 디깅. 덱은 `src/lib/deck.ts`, 화면은 `src/components/swipe/`
  - `?view=list`: 예전 목록 화면(DigApp)
  - 시작 화면 검색: `src/lib/startSearch.ts` (중계 서버 Spotify 검색 → 실패·결과 없음이면 MusicBrainz 검색)
- 정적 색인 (`public/idx/v1`)
  - git에 없음(.gitignore). `python scripts/build_index.py --reuse`로 만듦. 입력은 `Desktop\mb_index_out`
  - 형식: `p/{인물ID 앞 2글자}.json`(인물 → 작품·역할), `w/{작품ID 앞 3글자}.json`(작품 → 크레딧·대표 녹음)
  - 로더 `src/lib/idx/index.ts`. 색인이 없으면 API 경로로만 동작. `?noindex=1`로 비교 가능
  - 다른 PC에서 빌드하면 색인부터 다시 만들어야 함 (없으면 out/idx가 비어 배포됨)
- 중계 서버 (`proxy/`)
  - Vercel 프로젝트 `dbdigging-proxy`, 주소 https://dbdigging-proxy.vercel.app
  - Git 연결 없음. CLI로만 배포: `cd proxy; npx vercel --prod` (사용자가 직접 실행)
  - 엔드포인트: `/api/search` (Spotify 검색, `lang`, `match=artist`, `nameEn`), `/api/credits` (Genius 크레딧 역할)
  - 키는 Vercel 환경 변수(`process.env`)만 사용. CORS는 db-digging 주소만, `Vary: Origin, Accept-Language`
  - import 경로는 `.js` 확장자 필수(ESM). 오류도 CORS JSON으로 응답
  - 사이트 쪽 클라이언트: `src/lib/proxy.ts` (5초 시간 초과, 실패 시 ProxyError → 대체 경로)
- 크레딧 합치기 (`src/lib/credits.ts`)
  - `mergeCredits`: MusicBrainz 칩 + Genius 크레딧. 역할이 겹칠 때만 합침
  - 같은 사람 판단: `sameName`, 그리고 역할이 겹칠 때만 `looseSameName`(8자 이상 이름은 편집 거리 2 이하, 한 단어 이름 = 상대 이름 첫 단어)
  - `roleRank`: 작곡 → 작사 → 편곡 → 프로듀서 순
- Genius 연결 (`src/lib/geniusLink.ts`, 캐시 접두어 `gl2:`)
  - 후보 이름: 전체, 괄호 앞·안, 가운데 이니셜 뺀 형태
  - MusicBrainz 인물 검색 1회, score 90 이상, Person(또는 미상), 최대 3명 검증
  - 대표 이름(name·sort-name) 일치: 색인 작곡·작사·편곡 작품 또는 genius.com URL 관계가 있으면 인정
  - 별칭으로만 일치: genius.com URL 관계 또는 같은 곡의 이미 연결된 사람과 색인 공동 작품이 있어야 인정 (예: 최보라 → J-lin은 근거 없어 연결 안 함)
  - 근거 있는 후보가 정확히 1명일 때만 연결. MusicBrainz 503·429 실패는 저장하지 않음
  - 덱: 시작 곡 핵심 크레딧 0명이면 Genius 인물 최대 6명 연결(작곡·편곡 2명 먼저, 보통 우선순위). 다음 카드는 최대 6초 대기("만든 사람을 찾는 중"). 503 실패는 30초 뒤 1회 재시도
- 재생 순서 (`src/lib/preview.ts`, 카드 `SwipeCard.tsx`)
  - Deezer(ISRC) → iTunes(한·영 제목, Deezer ISRC 제목 포함) → Spotify 위젯(버튼 누를 때만 곡 ID 조회) → YouTube 임베드 → 검색 링크
  - 버전·길이 검사로 다른 녹음은 버림. 미리듣기 URL은 메모리에만 (저장 금지)
  - audio 요소 하나(`player`). 넘기기·담기 전 `player.stop()`, 늦게 온 이전 재생 요청은 seq로 버림
- 덱 비중·감쇠 (`src/lib/deck.ts`의 `WEIGHT`, `DECK`)
  - 시작 곡 인물 1.0, 가수 축 0.5(핵심 크레딧 0명일 때만), 담기 +1.0, 넘기기 −0.3, 최소 0.2, 집중 ×8
  - 카드가 넘어갈 때마다 ×0.7 감쇠(집중·'계속' 제외), 0.25 아래면 따라가는 사람에서 뺌(최소 1명 유지)
  - 다양성: 같은 가수 5장에 1곡, 3장마다 다른 분위기 (`DECK` 상수)

## 3. 규칙 (요약, 원문은 CLAUDE.md)

- 서버·DB·비밀 키를 사이트에 추가하지 않음. 외부 호출은 브라우저에서 (예외: `proxy/` 중계 서버)
- 키(Spotify·Genius)는 로컬 `.env.local`(git 제외), Vercel 환경 변수, Colab Secrets에만. 코드·로그·채팅·Notion·GitHub에 키 값을 쓰지 않음. `.env.local` 내용 출력 금지
- Genius는 비상업, 가사 본문 사용 금지. YouTube는 공식 임베드만
- 멜론 크롤링 데이터·코드 사용 금지
- 확인이 필요한 작업: main 병합, 운영 배포(`firebase deploy`), force push, Hosting 설정 변경, 중계 서버 배포(사용자가 직접)
- 단계마다 `npx tsc --noEmit`, `npm run build`, `npm test` 확인 후 미리보기 배포. 커밋은 단계별로
- 외부 API
  - MusicBrainz: 요청 간격 1.1초 이상, `fmt=json`, 캐시 사용 (초과 시 IP 차단 위험)
  - Node 기본 fetch로 MusicBrainz를 부르면 403 (User-Agent 필요). 점검은 브라우저(Playwright)로 하거나 User-Agent를 붙일 것
  - ReccoBeats 300ms 간격, Deezer는 JSONP만, iTunes 분당 약 20회
  - 응답 구조는 추측하지 말고 실제 응답을 보고 타입 작성
- 화면: 이모지·보라 그라데이션 금지, 모바일 우선 1열, 흰 배경·흑백·LP 슬리브, 하단 출처 표시 유지
- 오래 걸리는 명령(빌드·배포·브라우저 점검)은 포그라운드로 실행하고 끝까지 기다림
- 보고는 한국어로 짧게, 빌드 결과와 미리보기 주소 포함

## 4. 남은 문제

- 감쇠가 시작 곡 인물까지 빼는 문제: 0.7^4 ≈ 0.24 < 0.25라 넘기기만 하면 4장 만에 시작 곡 인물이 따라가는 사람에서 빠짐
- 가수 없는 검색에서 같은 제목의 커버곡이 위로 올라옴 (예: "아이와 나의 바다" → PianoBox)
- MusicBrainz 503이 잦음: Genius 연결·점검이 빠지기도 함 (mbGet 2·4초 재시도, 시작 화면 8초 재시도, Genius 연결 30초 1회 재시도로 완화만 함)
- Spotify 위젯 실제 재생은 브라우저에서 확인 못 함 (곡 ID 조회만 확인. 점검한 곡들은 iTunes로 재생됨)
- Genius 연결 상한(6명) 밖 인물은 칩을 눌러야 연결됨. junkmail은 MusicBrainz에 후보 없음
- 중계 서버 `nameEn` 배포 전이면 "밤편지 IU" 같은 영문 가수명 질의가 나뉘지 않음

## 5. 자주 쓰는 명령

- 테스트: `npm test` (`tsx scripts/test_filters.mts`)
- 타입 확인: `npx tsc --noEmit`
- 빌드: `npm run build` (정적 export → `out/`)
- 미리보기 배포: `npx firebase hosting:channel:deploy mvp`
- 중계 서버 배포(사용자가 실행): `cd proxy; npx vercel --prod`
- 색인 다시 만들기: `python scripts/build_index.py --reuse`
