/**
 * src/lib/filters.ts·credits.ts 규칙 테스트 (네트워크 없음). 실행: npm test
 * 2026-11-30 사례
 *  - IU "아이와 나의 바다": Inst. 버전이 재생되고 표지도 달랐다
 *  - NMIXX "Birthday Wish -Japanese ver.-": 한국어 버전이 재생됨, 발매일 2026-12-09(발매 전)
 *  - NMIXX "About Music": 18초 말소리, Promotion 발매만, EP + Spokenword
 * scripts/build_index.py selftest에도 같은 사례가 있다.
 */
import {
  artistChips,
  baseTitle,
  isBackingTrack,
  isNonSong,
  isUnreleased,
  isVersionRecording,
  lengthMatches,
  matchesRecording,
  versionTags,
} from "../src/lib/filters.ts";
import { looseSameName, mergeCredits, sameName } from "../src/lib/credits.ts";
import { candidateNames, judge } from "../src/lib/geniusLink.ts";
import { artistInQuery, dedupeSpotifyTracks, organizeSpotifyResults, titleIsQuery } from "../src/lib/startSearch.ts";
import { decayPeople, filterSingerSpotifyTracks, isTransientLookupError, personStatusNotice, WEIGHT } from "../src/lib/deck.ts";
import { MbError } from "../src/lib/mb/client.ts";
import { ProxyError } from "../src/lib/proxy.ts";

let failed = 0;
let passed = 0;
function check(name: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) passed++;
  else {
    failed++;
    console.log(`FAIL ${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  }
}

// ── 사례 1: IU "아이와 나의 바다" (MusicBrainz 길이 5:16, Deezer ISRC 조회 제목은 영어 "My sea") ──
const myBay = { title: "아이와 나의 바다", lengthMs: 316_000 };
check("아이와 나의 바다: iTunes Inst. 결과 버림", matchesRecording(myBay, { title: "아이와 나의 바다 (Inst.)", lengthMs: 316_000 }), false);
check("아이와 나의 바다: 원곡 결과 채택", matchesRecording(myBay, { title: "아이와 나의 바다", lengthMs: 315_400 }), true);
check("아이와 나의 바다: ISRC 조회 영어 제목도 채택 (제목 본문 비교 안 함)", matchesRecording(myBay, { title: "My sea", lengthMs: 316_000 }), true);
check("아이와 나의 바다: 길이 8초 차이 버림", matchesRecording(myBay, { title: "아이와 나의 바다", lengthMs: 308_000 }), false);
check("아이와 나의 바다: 원곡은 반주 아님", isBackingTrack("아이와 나의 바다"), false);

// ── 사례 2: NMIXX "Birthday Wish -Japanese ver.-" ──
const bw = { title: "Birthday Wish -Japanese ver.-" };
check("Birthday Wish JP: 버전 녹음으로 인식", isVersionRecording(bw.title), true);
check("Birthday Wish JP: 버전 종류", [...versionTags(bw.title)], ["ja"]);
check("Birthday Wish JP: 한국어 결과 버림", matchesRecording(bw, { title: "Birthday Wish" }), false);
check("Birthday Wish JP: 일본어 결과 채택", matchesRecording(bw, { title: "Birthday Wish (Japanese ver.)" }), true);
check("Birthday Wish JP: Karaoke 결과 버림", matchesRecording(bw, { title: "Birthday Wish (Karaoke Version Originally Performed by NMIXX)" }), false);
check("Birthday Wish JP: 발매 전 (2026-12-09)", isUnreleased("2026-12-09", "2026-11-30"), true);
check("Birthday Wish JP: 제목 본문", baseTitle(bw.title), "Birthday Wish");
check("한국어 원곡은 일본어 결과 버림", matchesRecording({ title: "Birthday Wish" }, { title: "Birthday Wish (Japanese ver.)" }), false);

// ── 사례 3: NMIXX "About Music" ──
check("About Music: 18초", isNonSong({ lengthMs: 18_000 }), true);
check("About Music: Promotion 발매만", isNonSong({ statuses: ["Promotion"] }), true);
check("About Music: EP + Spokenword", isNonSong({ secondaryTypes: [["Spokenword"]] }), true);
check("보통 곡: 3분 Official 앨범", isNonSong({ lengthMs: 180_000, statuses: ["Official", "Promotion"], secondaryTypes: [[], ["Spokenword"]] }), false);
check("길이·상태 모름은 통과", isNonSong({}), false);

// ── 버전 표기 형식 확장 ──
check("～ver.～", isVersionRecording("Song ～ver.～"), true);
check("전각 괄호 （Japanese ver.）", isVersionRecording("Song（Japanese ver.）"), true);
check("【Live】", isVersionRecording("Song【Live】"), true);
check("「Inst.」 반주", isBackingTrack("Song「Inst.」"), true);
check("Japanese Version (괄호 없음)", isVersionRecording("Song Japanese Version"), true);
check("(Jpn Ver.)", [...versionTags("Song (Jpn Ver.)")], ["ja"]);
check("제목 본문 단어는 안 봄 (Karaoke Night)", isBackingTrack("Karaoke Night"), false);
check("Mr. Chu는 반주 아님", isBackingTrack("Mr. Chu"), false);
check("하이픈 제목 (Up - Down)은 버전 아님", isVersionRecording("Up - Down"), false);

// ── 발매일·길이 ──
check("연도만 2026은 이미 나온 것으로", isUnreleased("2026", "2026-11-30"), false);
check("2027은 발매 전", isUnreleased("2027", "2026-11-30"), true);
check("날짜 모름", isUnreleased("", "2026-11-30"), false);
check("길이 4초 차이 통과", lengthMatches(200_000, 204_000), true);
check("길이 6초 차이 버림", lengthMatches(200_000, 206_000), false);
check("길이 모르면 통과", lengthMatches(null, 206_000), true);

// ── 가수 칩 ──
check("IU feat. DEAN (artist-credit)", artistChips("IU feat. DEAN", { credits: ["IU", "DEAN"] }), ["IU", "DEAN"]);
check("IU feat. DEAN (수만 앎)", artistChips("IU feat. DEAN", { count: 2 }), ["IU", "DEAN"]);
check("그룹명 안의 & (1명)", artistChips("Earth, Wind & Fire", { count: 1 }), ["Earth, Wind & Fire"]);
check("A & B (2명)", artistChips("Kenzie & aespa", { count: 2 }), ["Kenzie", "aespa"]);
check("나눈 수가 다르면 그대로", artistChips("Simon & Garfunkel x Friend", { count: 2 }), ["Simon & Garfunkel x Friend"]);

// ── MusicBrainz·Genius 크레딧 합치기 (같은 사람 판단: scripts/genius_probe.mjs sameName 규칙) ──
check("한글 (로마자) 표기 ↔ 로마자", sameName("최보라 (Choi Bo Ra)", "Choi Bora"), true);
check("가운데 이름 ↔ 단어 포함", sameName("Ryan S. Jhun", "RYAN JHUN"), true);
check("대소문자만 다름", sameName("Kenzie", "KENZIE"), true);
check("로마자 표기가 다르면 다른 사람 (Jang ↔ Chang)", sameName("장승민 (Jang Seung Min)", "Chang Seungmin"), false);
check("한 단어 이름은 포함으로 묶지 않음", sameName("IU", "IU Kim"), false);
const mbM = [
  { personId: "k", name: "Kenzie", role: "작곡", roles: ["작곡"] },
  { personId: "x", name: "Yoo Young Jin", role: "작사·작곡", roles: ["작사·작곡"] },
];
const merged = mergeCredits(mbM, [
  { name: "KENZIE", url: null, roles: ["작곡", "편곡"] },
  { name: "유영진 (Yoo Young Jin)", url: null, roles: ["작사"] },
  { name: "Kenzie", url: null, roles: ["프로듀서"] },
  { name: "Ryan S. Jhun", url: null, roles: ["편곡"] },
]);
check("같은 사람·같은 역할은 MusicBrainz 칩에 합침", merged.mb.map((m) => m.alsoGenius), [true, true]);
check("Genius에만 있는 사람·다른 역할은 따로", merged.geniusOnly.map((g) => g.name), ["Kenzie", "Ryan S. Jhun"]);
check("MusicBrainz 0명이면 Genius 인물만", mergeCredits([], [{ name: "A", url: null, roles: ["작곡"] }]).geniusOnly.length, 1);

// ── [2] 같은 사람 중복 (같은 곡·역할이 겹칠 때만): Flu (IU) 사례 ──
check("철자 차이 Zaccariah ↔ Zachariah Palmer", looseSameName("Zaccariah Palmer", "Zachariah Palmer"), true);
check("이름만 Madilyn ↔ Madilyn Bailey", looseSameName("Madilyn", "Madilyn Bailey"), true);
check("짧은 이름은 편집 거리로 묶지 않음 (Kenzie ↔ Kenzo)", looseSameName("Kenzie", "Kenzo"), false);
check("다른 사람 (Mathias Wang ↔ Nick Hahn)", looseSameName("Mathias Wang", "Nick Hahn"), false);
const flu = mergeCredits(
  [
    { personId: "z", name: "Zaccariah Palmer", role: "작곡", roles: ["작곡"] },
    { personId: "m", name: "Madilyn Bailey", role: "작사·작곡", roles: ["작사·작곡"] },
    { personId: "i", name: "IU", role: "작사", roles: ["작사"] },
  ],
  [
    { name: "Zachariah Palmer", url: null, roles: ["작곡"] },
    { name: "Madilyn", url: null, roles: ["작곡"] },
    { name: "IU (아이유)", url: null, roles: ["작사"] },
    { name: "Zachariah Palmer", url: null, roles: ["프로듀서"] },
  ],
);
check("Flu: 철자 차이·이름만·한글 병기 모두 MusicBrainz 칩에 합침", flu.mb.map((m) => m.alsoGenius), [true, true, true]);
check("Flu: 역할이 다른 같은 사람은 따로 (느슨한 규칙은 역할이 겹칠 때만)", flu.geniusOnly.map((g) => `${g.name}:${g.roles}`), ["Zachariah Palmer:프로듀서"]);

// ── [1] Genius 인물 → MusicBrainz 연결 후보 이름 ──
check("후보 이름: 가운데 이니셜 빼기", candidateNames("Ryan S. Jhun"), ["Ryan S. Jhun", "Ryan Jhun"]);
check("후보 이름: 한글 (로마자)", candidateNames("최보라 (Choi Bo Ra)"), ["최보라 (Choi Bo Ra)", "최보라", "Choi Bo Ra"]);
// 연결 판단: 대표 이름이 맞으면 색인 작품 또는 genius.com 링크, 별칭만 맞으면 genius.com 링크 또는 공동 크레딧
check("판단: 대표 이름 + 색인 작품", judge({ nameMatch: true, indexWorks: true, coCredit: 0 }), true);
check("판단: 대표 이름 + 근거 없음", judge({ nameMatch: true, indexWorks: false, geniusUrl: false, coCredit: 0 }), false);
check("판단: 별칭만 + 색인 작품만 (최보라 → J-lin 사례)", judge({ nameMatch: false, indexWorks: true, geniusUrl: false, coCredit: 0 }), false);
check("판단: 별칭만 + genius.com 링크", judge({ nameMatch: false, indexWorks: false, geniusUrl: true, coCredit: 0 }), true);
check("판단: 별칭만 + 공동 크레딧", judge({ nameMatch: false, indexWorks: true, geniusUrl: false, coCredit: 1 }), true);

// ── [4] 시작 화면 정렬 ──
const t = (name: string, artists: Array<[string, string?]>) => ({
  id: name, name, artists: artists.map(([n, e], i) => ({ id: String(i), name: n, nameEn: e })),
  album: { name: "", release_date: "", image: null }, isrc: null, duration_ms: 0,
});
check("밤편지 IU ↔ 아이유(nameEn IU)", artistInQuery(t("밤편지", [["아이유", "IU"]]), "밤편지 IU"), true);
check("가수 없는 질의: 제목이 같은 곡", titleIsQuery(t("Love Is Lonely", [["NMIXX"]]), "love is lonely"), true);
check("가수 없는 질의: 다른 곡", titleIsQuery(t("Run For Roses", [["NMIXX"]]), "love is lonely"), false);

// ── 덱 감쇠: 시작 곡 인물은 유지, 나중에 합류한 사람만 감쇠 ──
{
  const people = new Map([
    ["o1", { personId: "o1", weight: WEIGHT.ORIGIN, origin: true }],
    ["o2", { personId: "o2", weight: WEIGHT.ORIGIN, origin: true }],
    ["o3", { personId: "o3", weight: WEIGHT.ORIGIN, origin: true }],
    ["j1", { personId: "j1", weight: WEIGHT.KEEP }],
    ["j2", { personId: "j2", weight: WEIGHT.KEEP }],
  ]);
  const pinned = new Set(["j2"]);
  decayPeople(people, { pinned });
  check("감쇠 1회: 담기 합류 인물은 ×DECAY", Number(people.get("j1")?.weight.toFixed(4)), WEIGHT.KEEP * WEIGHT.DECAY);
  check("감쇠 1회: 시작 곡 인물은 비중 그대로", people.get("o1")?.weight, WEIGHT.ORIGIN);
  check("감쇠 1회: '계속' 누른 합류 인물은 비중 그대로", people.get("j2")?.weight, WEIGHT.KEEP);
  // 5번 더 넘겨 총 6장 경과
  for (let i = 0; i < 5; i++) decayPeople(people, { pinned });
  check("감쇠 6회: 시작 곡 인물 3명 모두 남음", ["o1", "o2", "o3"].every((id) => people.has(id)), true);
  check("감쇠 6회: 시작 곡 인물 비중 그대로", [people.get("o1")?.weight, people.get("o2")?.weight, people.get("o3")?.weight], [1, 1, 1]);
  check("감쇠 6회: 담기 합류 인물은 DROP_BELOW 아래로 빠져 제거됨", people.has("j1"), false);
  check("감쇠 6회: '계속' 누른 합류 인물은 남음", people.has("j2"), true);
  // 시작 곡 인물이 넘기기로 MIN(0.2 < 0.25)까지 내려가도 감쇠로 빠지지 않음
  people.get("o3")!.weight = WEIGHT.MIN;
  decayPeople(people, { pinned });
  check("시작 곡 인물 넘기기 MIN(0.2)도 감쇠로 빠지지 않음", people.get("o3")?.weight, WEIGHT.MIN);
}

// ── [1] 소진 오판 방지·문구 구분·가수 축 Spotify 보충 필터 ──
check("일시 오류 판별: MB 503", isTransientLookupError(new MbError("busy", 503)), true);
check("일시 오류 판별: Proxy 429", isTransientLookupError(new ProxyError(429)), true);
check("일시 오류 판별: 네트워크 TypeError", isTransientLookupError(new TypeError("Failed to fetch")), true);
check("일시 오류 판별: MB 404는 일시 오류 아님", isTransientLookupError(new MbError("not found", 404)), false);
check(
  "문구: 조회 실패",
  personStatusNotice("OBSG", { personId: "obsg", failed: true, madeCards: 0, priorSeenCount: 0 }),
  { text: "OBSG의 곡을 불러오지 못했어요. 잠시 뒤 다시 시도할게요" },
);
check(
  "문구: 이전 세션 seen 때문에 후보 0",
  personStatusNotice("제휘", { personId: "jh", madeCards: 0, priorSeenCount: 3 }),
  { text: "제휘의 곡은 전에 다 봤어요", action: { label: "다시 보기", personId: "jh" } },
);
check(
  "문구: 이번 세션에서 다 봄",
  personStatusNotice("제휘", { personId: "jh", madeCards: 2, priorSeenCount: 1 }),
  { text: "제휘의 곡 중 찾을 수 있는 곡은 다 봤어요" },
);
{
  const sp = (id: string, name: string, aid: string, aname: string, isrc: string, ms = 200_000, date = "2020-01-03") => ({
    id,
    name,
    artists: [{ id: aid, name: aname }],
    album: { name: "오방신과", release_date: date, image: null },
    isrc,
    duration_ms: ms,
  });
  const filtered = filterSingerSpotifyTracks(
    [
      sp("1", "어랑브루지", "obsgId", "OBSG", "KRMIM2008617"),
      sp("2", "허송세월말어라", "obsgId", "OBSG", "KRMIM2008610"),
      sp("3", "싫은 민요 - 2023 Remastered Version", "obsgId", "OBSG", "KSA012283353"),
      sp("4", "어랑브루지 (Inst.)", "obsgId", "OBSG", "KRMIM2008699"),
      sp("5", "짧은 인트로", "obsgId", "OBSG", "KRMIM2008600", 25_000),
      sp("6", "OBSESSION", "otherId", "lamont4u", "QT3FF2669021"),
    ],
    "OBSG",
    { knownIsrc: "KRMIM2008610", today: "2026-11-30" },
  );
  check("OBSG 보충 필터: 가수 ID 일치 + 버전·반주·비곡 제외", filtered.tracks.map((x) => x.name), ["어랑브루지", "허송세월말어라"]);
}

// ── [2] 검색 결과 합치기·커버 접기 ("밤편지", "싫은 날" 실제 Spotify 응답 사례) ──
{
  const tr = (
    id: string,
    name: string,
    aid: string,
    aname: string,
    album: string,
    date: string,
    isrc: string | null,
    nameEn?: string,
  ) => ({
    id,
    name,
    artists: [{ id: aid, name: aname, ...(nameEn ? { nameEn } : {}) }],
    album: { name: album, release_date: date, image: null },
    isrc,
    duration_ms: 230_000,
  });

  const nightLetter = organizeSpotifyResults(
    [
      tr("iu1", "밤편지", "iu", "아이유", "밤편지", "2017-03-24", "KRA381700611", "IU"),
      tr("h1", "night letter", "ho", "Hoonnie", "hoonnie bootleg v2", "2026-08-11", "QT6G32631635"),
      tr("iu2", "밤편지", "iu", "아이유", "Palette", "2017-04-21", "KRA381700868", "IU"),
      tr("fm", "밤편지 [피아노]", "flow", "Flow Music", "가요 피아노", "2024-01-11", "QZPJ32326882"),
      tr("pa", "밤편지", "part", "Piano Art", "카페에서 듣기 좋은 가요 발라드 감성 피아노 모음집", "2019-03-13", "KRRAR1907289"),
      tr("pg", "밤편지", "pguy", "Piano Guy", "피아노로 듣는 발라드 인기가요 2", "2019-10-29", "KRRAR1922546"),
    ],
    "밤편지",
  );
  check("밤편지: 중복 합쳐 가장 이른 발매 1곡만 위", nightLetter.matched.map((x) => `${x.id}:${x.album.release_date}`), ["iu1:2017-03-24"]);
  check(
    "밤편지: Flow Music·Piano Art·Piano Guy 모두 다른 결과로 접힘",
    ["fm", "pa", "pg"].every((id) => nightLetter.others.some((x) => x.id === id)),
    true,
  );
  check("밤편지: Palette 중복본 제거됨", nightLetter.others.some((x) => x.id === "iu2"), false);

  const badDay = organizeSpotifyResults(
    [
      tr("bd2", "싫은 날", "iu", "아이유", "Modern Times - Epilogue", "2013-12-20", "KRA381205845", "IU"),
      tr("bd1", "싫은 날", "iu", "아이유", "Modern Times", "2013-10-08", "KRA381205197", "IU"),
      tr("bgm", "싫은 날", "bgmt", "BGM Teacher", "봄냄새 맡으러 가자 (PICNIC)", "2026-09-14", "KRMIM2008325"),
      tr("s1", "아무 말도 하기 싫은 날", "sonn", "SONN985", "아무 말도 하기 싫은 날", "2025-08-20", "QZTB72553239"),
      tr("s2", "아무 말도 하기 싫은 날", "sonn", "SONN985", "혼잣말로 시작된 노래", "2025-06-20", "QZTB72553239"),
      tr("mr", "싫은 날(87806) MR", "ky", "KY Noraebang", "2030 여자 발라드 MR", "2021-08-30", "QZNCB2166247"),
    ],
    "싫은 날",
  );
  check("싫은 날: 이른 발매(2013-10-08) 대표 1곡만 위", badDay.matched.map((x) => `${x.id}:${x.album.release_date}`), ["bd1:2013-10-08"]);
  check("싫은 날: BGM Teacher·MR 접힘", ["bgm", "mr"].every((id) => badDay.others.some((x) => x.id === id)), true);
  check("싫은 날: 같은 ISRC 중복은 이른 발매(s2)로 합침", dedupeSpotifyTracks([
    tr("s1", "아무 말도 하기 싫은 날", "sonn", "SONN985", "A", "2025-08-20", "QZTB72553239"),
    tr("s2", "아무 말도 하기 싫은 날", "sonn", "SONN985", "B", "2025-06-20", "QZTB72553239"),
  ]).map((x) => x.id), ["s2"]);
}

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
