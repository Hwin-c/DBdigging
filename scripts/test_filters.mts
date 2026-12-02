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
  artistMatches,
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
import {
  decayPeople,
  filterSingerSpotifyTracks,
  isBlockedByKeptFilter,
  isTransientLookupError,
  josaIga,
  modeMatch,
  personStatusNotice,
  simLevel,
  SOUND,
  soundDiff,
  WEIGHT,
} from "../src/lib/deck.ts";
import { featureVector, normTempo, similarity, soundDistance, type AudioFeatures } from "../src/lib/audio.ts";
import { MbError } from "../src/lib/mb/client.ts";
import { AudioSegmentTracker, pickDeezerSearchResult, pickItunesResult } from "../src/lib/preview.ts";
import { pickSpotifyWidgetTrack, ProxyError } from "../src/lib/proxy.ts";
import { songInputFromCard } from "../src/lib/profile/cardInfo.ts";
import {
  buildCreditGraph,
  buildProfileHeadline,
  computeEasyPeople,
  computeNetworkMetrics,
  computeTopLists,
  dedupeAlbumCovers,
  emptyProfileState,
  mergeNoteItemsIntoProfile,
  mergeProfileStates,
  playTrackedSince,
  profileSongsToNoteItems,
  recordKeepSong,
  recordPlaySong,
  recordProfileSettings,
  recordSkipSong,
  recordStartSession,
  recordUnkeepSong,
  type ProfileSongInput,
} from "../src/lib/profile/aggregate.ts";
import {
  buildKeptSongLookup,
  selectMakerWorksFromIndex,
  selectSingerTracksFromSpotify,
} from "../src/lib/profile/personWorks.ts";
import { isGeniusDefaultImage } from "../proxy/lib/genius.ts";
import type { NoteItem } from "../src/lib/note.ts";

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

// ── [B·E] 사용자 음악 프로필 집계: in-degree, 중복 집계 방지, 로그인 전후 합치기 ──
{
  const songA: ProfileSongInput = {
    id: "song-a",
    title: "밤편지",
    artist: "아이유",
    makers: [
      { id: "jehwi", name: "제휘", roles: ["작곡", "편곡"] },
      { id: "iu", name: "아이유", roles: ["작사"] },
    ],
    singers: [{ id: "iu", name: "아이유" }],
  };
  const songB: ProfileSongInput = {
    id: "song-b",
    title: "나의 옛날이야기",
    artist: "아이유",
    makers: [{ id: "jehwi", name: "제휘", roles: ["편곡"] }],
    singers: [{ id: "iu", name: "아이유" }],
  };
  const songC: ProfileSongInput = {
    id: "song-c",
    title: "Supernova",
    artist: "aespa",
    makers: [
      { id: "kenzie", name: "Kenzie", roles: ["작곡", "작사"] },
      { id: "gn:Dem Jointz", name: "Dem Jointz", roles: ["작곡"] },
    ],
    singers: [{ id: "aespa", name: "aespa" }],
  };
  const songSkipped: ProfileSongInput = {
    id: "song-skip",
    title: "넘긴 곡",
    artist: "가수X",
    makers: [{ id: "jehwi", name: "제휘", roles: ["작곡"] }],
    singers: [{ id: "sx", name: "가수X" }],
  };

  let anon = emptyProfileState("merge-anon-1", 1000);
  anon = recordStartSession(anon, {
    sessionId: "ses-1",
    song: songA,
    path: [{ kind: "song", id: "song-a", label: "밤편지" }],
    at: 1000,
  });
  anon = recordPlaySong(anon, songA, { playMs: 12_000, countPlay: true, sessionId: "ses-1", at: 1100 });
  anon = recordKeepSong(anon, songA, { sessionId: "ses-1", at: 1200 });
  // 같은 곡을 다시 담아도 kept·keptSongs(in-degree)·songsSeen 중복 증가 안 됨
  anon = recordKeepSong(anon, songA, { sessionId: "ses-1", at: 1300 });
  anon = recordSkipSong(anon, songSkipped, { sessionId: "ses-1", at: 1400 });
  anon = recordKeepSong(anon, songB, { sessionId: "ses-1", at: 1500 });

  check("같은 곡 중복 담기: totals.kept는 2곡", anon.totals.kept, 2);
  check("같은 곡 중복 담기: songsSeen은 고유 곡 수 3곡", anon.totals.songsSeen, 3);
  check("in-degree: 제휘는 담은 2곡 참여(넘긴 곡 제외, 한 곡 다중 역할도 1회)", anon.people["jehwi"]?.keptSongs, 2);
  check("in-degree: 아이유는 작사+가수 동시 참여여도 곡당 1회씩 2곡", anon.people["iu"]?.keptSongs, 2);
  check("담은 곡 2곡(<3)일 때 지도는 비워 둠", buildCreditGraph(anon, 30).nodes.length, 0);

  // 원격(Firestore)에 이미 song-a(담음, 20초 재생)와 song-c(담음)가 있던 상태에서 로그인 병합
  let remote = emptyProfileState("u_user1", 500);
  remote = recordKeepSong(remote, songA, { at: 600 });
  remote = recordPlaySong(remote, songA, { playMs: 20_000, countPlay: true, at: 700 });
  remote = recordKeepSong(remote, songC, { at: 800 });

  const merged1 = mergeProfileStates(remote, anon);
  check("로그인 병합: 중복 아님", merged1.skippedDuplicate, false);
  check("로그인 병합: 양쪽에 있던 song-a가 중복 집계되지 않고 kept 총 3곡(a,b,c)", merged1.state.totals.kept, 3);
  check("로그인 병합: song-a 재생 시간 합산(20s+12s=32s)", merged1.state.songs["song-a"]?.playMs, 32_000);
  check("로그인 병합: 제휘 in-degree는 여전히 2곡(a,b)", merged1.state.people["jehwi"]?.keptSongs, 2);
  check("담은 곡 3곡 이상이면 지도 노드 생성", buildCreditGraph(merged1.state, 30).nodes.length > 0, true);

  // 같은 mergeId로 두 번째 합치기 시도 시 중복 방지
  const merged2 = mergeProfileStates(merged1.state, anon);
  check("로그인 중복 병합 방지: skippedDuplicate=true", merged2.skippedDuplicate, true);
  check("로그인 중복 병합 방지: 재생 시간 그대로 유지", merged2.state.songs["song-a"]?.playMs, 32_000);

  const top = computeTopLists(merged1.state, 5);
  check("Top 만든 사람 1위는 keptSongs 2곡인 제휘", top.makers[0]?.id, "jehwi");
}

// ── [B] firestore.rules 정적 검증 ──
{
  const fs = await import("node:fs");
  const rules = fs.readFileSync(new URL("../firestore.rules", import.meta.url), "utf8");
  check("firestore.rules: users/{uid} 본인만 허용", /match\s+\/users\/\{uid\}[\s\S]*request\.auth\.uid\s*==\s*uid/.test(rules), true);
  check("firestore.rules: 하위 컬렉션 재귀 와일드카드 포함", /match\s+\/\{document=\*\*\}/.test(rules), true);
  check("firestore.rules: 기본 전체 거부 포함", /allow\s+read,\s*write:\s*if\s*false/.test(rules), true);
}

// ── [profile2] 노트 병합 중복 방지, 노트 지우기 keptSongs 감소, 다리 역할·묶음 수, Top 5 기준 ──
{
  const legacyNote: NoteItem[] = [
    {
      id: "n-1",
      title: "밤편지",
      artist: "아이유",
      cover: "https://example.com/c1.jpg",
      people: [
        { id: "kenzie", name: "KENZIE", role: "작곡" },
        { id: "jehwi", name: "제휘", role: "작곡" },
      ],
      addedAt: 1000,
    },
    {
      id: "n-2",
      title: "Supernova",
      artist: "aespa",
      cover: "https://example.com/c2.jpg",
      people: [{ id: "kenzie", name: "KENZIE", role: "작사" }],
      addedAt: 2000,
    },
    {
      id: "n-3",
      title: "Red Flavor",
      artist: "Red Velvet",
      cover: "https://example.com/c3.jpg",
      people: [{ id: "kenzie", name: "KENZIE", role: "작곡" }],
      addedAt: 3000,
    },
    {
      id: "n-4",
      title: "허송세월말어라",
      artist: "OBSG",
      people: [{ id: "obsg-m", name: "이희수", role: "작곡" }],
      addedAt: 4000,
    },
  ];

  const base = emptyProfileState("u_test", 500);
  const firstMerge = mergeNoteItemsIntoProfile(base, legacyNote, { now: 5000 });
  check("노트 1회 합치기: 4곡 합쳐짐", firstMerge.mergedCount, 4);
  check("노트 1회 합치기: skippedDuplicate=false", firstMerge.skippedDuplicate, false);
  check("노트 1회 합치기: KENZIE keptSongs=3(in-degree)", firstMerge.state.people["kenzie"]?.keptSongs, 3);
  check("노트 1회 합치기: 제휘 keptSongs=1", firstMerge.state.people["jehwi"]?.keptSongs, 1);
  check("노트 목록 변환: 최근 추가 순 4곡", profileSongsToNoteItems(firstMerge.state).map((x) => x.id), [
    "n-4",
    "n-3",
    "n-2",
    "n-1",
  ]);

  const secondMerge = mergeNoteItemsIntoProfile(firstMerge.state, legacyNote, { now: 6000 });
  check("노트 중복 합치기 방지: skippedDuplicate=true", secondMerge.skippedDuplicate, true);
  check("노트 중복 합치기 방지: KENZIE keptSongs 그대로 3", secondMerge.state.people["kenzie"]?.keptSongs, 3);

  // 한 문장 요약 확인 (상위 2명: KENZIE 3곡, 제휘 1곡 또는 이희수 1곡)
  check(
    "맨 위 한 문장 요약: KENZIE 포함",
    buildProfileHeadline(firstMerge.state)?.startsWith("당신이 담은 곡은 KENZIE와 "),
    true,
  );

  // 연결 지도 기본 필터(keptSongs >= 2) vs 모두 보기(>= 1)
  const defaultGraph = buildCreditGraph(firstMerge.state, 30, 2);
  const allGraph = buildCreditGraph(firstMerge.state, 30, 1);
  check(
    "연결 지도 기본(keptSongs>=2): 사람 노드는 KENZIE 1명만",
    defaultGraph.nodes.filter((n) => n.kind === "person").map((n) => n.id),
    ["p:kenzie"],
  );
  check(
    "연결 지도 모두 보기(keptSongs>=1): 1곡 참여 인물 포함",
    allGraph.nodes.filter((n) => n.kind === "person").length > 1,
    true,
  );

  // 네트워크로 보면: 다리 역할(서로 다른 가수 3명의 곡을 잇는 KENZIE) + 묶음 수(KENZIE로 연결된 3곡 덩어리 + 독립된 OBSG 1곡 = 2묶음)
  const net = computeNetworkMetrics(firstMerge.state, 5);
  check(
    "다리 역할: 3명 가수를 잇는 KENZIE만 포함(1명 가수만 맡은 제휘·이희수 제외)",
    net.bridges.map((b) => `${b.id}:${b.singerCount}`),
    ["kenzie:3"],
  );
  check("묶음 수: 연결된 덩어리 2개", net.componentCount, 2);

  // 노트에서 곡 지우기(unkeep): kept=false 및 연결 인물 keptSongs 감소
  const afterUnkeep = recordUnkeepSong(firstMerge.state, "n-1", 7000);
  check("노트 지우기: n-1 kept=false", afterUnkeep.songs["n-1"]?.kept, false);
  check("노트 지우기: 전체 담은 곡 3곡으로 감소", afterUnkeep.totals.kept, 3);
  check("노트 지우기: KENZIE keptSongs 3→2 감소", afterUnkeep.people["kenzie"]?.keptSongs, 2);
  check("노트 지우기: 제휘 keptSongs 1→0 감소", afterUnkeep.people["jehwi"]?.keptSongs, 0);

  // force 재계산 시 명시적으로 지운 곡(n-1)은 되살리지 않음
  const afterForce = mergeNoteItemsIntoProfile(afterUnkeep, legacyNote, { force: true, now: 8000 });
  check("프로필 다시 계산(force): 지운 곡(n-1)은 복구되지 않음", afterForce.state.songs["n-1"]?.kept, false);

  // Top 5 기준: 탐색만 한 곡(kept=false)은 재생 시간이 길어도 제외, 담은 곡은 재생 시간 → 다시 듣기 순
  let s = afterUnkeep;
  // 탐색만 한 곡에 99초 재생 기록
  s = recordPlaySong(
    s,
    { id: "explored-only", title: "스쳐간 곡", artist: "가수Z", makers: [], singers: [{ id: "sz", name: "가수Z" }] },
    { playMs: 99_000, countPlay: true, at: 8100 },
  );
  // 담은 곡 n-2(15초, 1회 재생=replays 0), n-3(15초, 3회 재생=replays 2), n-4(30초, 1회 재생)
  s = recordPlaySong(s, { id: "n-2", title: "Supernova", artist: "aespa", makers: [], singers: [] }, { playMs: 15_000, countPlay: true, at: 8200 });
  s = recordPlaySong(s, { id: "n-3", title: "Red Flavor", artist: "Red Velvet", makers: [], singers: [] }, { playMs: 5_000, countPlay: true, at: 8300 });
  s = recordPlaySong(s, { id: "n-3", title: "Red Flavor", artist: "Red Velvet", makers: [], singers: [] }, { playMs: 5_000, countPlay: true, at: 8400 });
  s = recordPlaySong(s, { id: "n-3", title: "Red Flavor", artist: "Red Velvet", makers: [], singers: [] }, { playMs: 5_000, countPlay: true, at: 8500 });
  s = recordPlaySong(s, { id: "n-4", title: "허송세월말어라", artist: "OBSG", makers: [], singers: [] }, { playMs: 30_000, countPlay: true, at: 8600 });

  const top5 = computeTopLists(s, 5);
  check("Top 5 곡: 탐색만 한 곡(explored-only, 지운 n-1) 완전 제외", top5.songs.some((x) => x.id === "explored-only" || x.id === "n-1"), false);
  check("Top 5 곡 정렬: 재생 시간(30s) → 동률 시 다시 듣기(replays 2 > 0)", top5.songs.map((x) => x.id), ["n-4", "n-3", "n-2"]);

  // Genius 기본 아바타 판별 규칙 검증
  check("Genius 기본 아바타 감지: default_cover_image.png", isGeniusDefaultImage("https://assets.genius.com/images/default_cover_image.png?1700"), true);
  check("Genius 기본 아바타 감지: default_avatar_300.png", isGeniusDefaultImage("https://assets.genius.com/images/default_avatar_300.png"), true);
  check("Genius 실사진 통과: images.genius.com", isGeniusDefaultImage("https://images.genius.com/abcd1234.1000x1000x1.jpg"), false);
}

// ── [0] 버그: 거짓말도 보여요 - OH MY GIRL에 KOYOTE 표지·미리듣기 오매칭 방지 ──
{
  check("가수 일치: OH MY GIRL vs KOYOTE 불일치", artistMatches("KOYOTE", "OH MY GIRL"), false);
  check("가수 일치: OH MY GIRL vs Kim Hyun Chul 불일치", artistMatches("Kim Hyun Chul", "OH MY GIRL"), false);
  check("가수 일치: OH MY GIRL vs 오마이걸 (한영 표기 일치)", artistMatches("오마이걸", "OH MY GIRL"), true);
  check("가수 일치: 오마이걸 vs OH MY GIRL (한영 역방향 일치)", artistMatches("OH MY GIRL", "오마이걸"), true);
  check("가수 일치: MB 별칭으로 아이유 ↔ IU 일치", artistMatches("IU", "아이유", ["IU", "아이유"]), true);

  // 실제 iTunes US 응답 재현 ("거짓말도 보여요 OH MY GIRL", lengthMs ≈ 238000)
  const itunesUsResults = [
    { trackName: "Lies you can see", artistName: "OH MY GIRL", previewUrl: "https://example.com/omg.m4a", trackTimeMillis: 238018, artworkUrl100: "https://example.com/omg/100x100bb.jpg" },
    { trackName: "거짓말도 보여요", artistName: "Kim Hyun Chul", previewUrl: "https://example.com/khc.m4a", trackTimeMillis: 306040, artworkUrl100: "https://example.com/khc/100x100bb.jpg" },
    { trackName: "거짓말도 보여요", artistName: "KOYOTE", previewUrl: "https://example.com/koyote.m4a", trackTimeMillis: 234420, artworkUrl100: "https://example.com/koyote/100x100bb.jpg" },
    { trackName: "거짓말도 보여요 (Instrumental)", artistName: "KOYOTE", previewUrl: "https://example.com/koyote-inst.m4a", trackTimeMillis: 234315 },
  ];
  const pickedKorean = pickItunesResult(itunesUsResults, ["거짓말도 보여요"], "OH MY GIRL", { title: "거짓말도 보여요", lengthMs: 238000 });
  check("iTunes: 거짓말도 보여요 - OH MY GIRL에서 KOYOTE 채택 안 함(미리듣기 없음)", pickedKorean, undefined);

  const pickedEnglishAlias = pickItunesResult(itunesUsResults, ["Lies you can see"], "OH MY GIRL", { title: "거짓말도 보여요", lengthMs: 238000 });
  check("iTunes: 영문 별칭 Lies you can see에서는 OH MY GIRL 채택", pickedEnglishAlias?.artistName, "OH MY GIRL");

  const pickedKoArtist = pickItunesResult(
    [{ trackName: "거짓말도 보여요", artistName: "오마이걸", previewUrl: "https://example.com/omg-kr.m4a", trackTimeMillis: 238000 }],
    ["거짓말도 보여요"],
    "OH MY GIRL",
    { title: "거짓말도 보여요", lengthMs: 238000 },
  );
  check("iTunes: 한글 가수 표기(오마이걸)는 OH MY GIRL과 일치해 채택", pickedKoArtist?.artistName, "오마이걸");

  // Deezer 제목·가수 검색도 KOYOTE 제외, 오마이걸 채택
  const dzWrong = pickDeezerSearchResult(
    [{ id: 1, title: "거짓말도 보여요", duration: 234, preview: "https://example.com/dz-k.mp3", artist: { name: "KOYOTE" } }],
    "거짓말도 보여요",
    "OH MY GIRL",
    { title: "거짓말도 보여요", lengthMs: 238000 },
  );
  check("Deezer 검색: KOYOTE 제외", dzWrong, undefined);

  const dzRight = pickDeezerSearchResult(
    [{ id: 2, title: "거짓말도 보여요", duration: 238, preview: "https://example.com/dz-o.mp3", artist: { name: "오마이걸" } }],
    "거짓말도 보여요",
    "OH MY GIRL",
    { title: "거짓말도 보여요", lengthMs: 238000 },
  );
  check("Deezer 검색: 오마이걸 ↔ OH MY GIRL 채택", dzRight?.id, 2);

  // Spotify 위젯 제목 검색도 KOYOTE 제외, 오마이걸 채택
  const spWrong = pickSpotifyWidgetTrack(
    [{ id: "sp-koyote", name: "거짓말도 보여요", artists: [{ id: "ak", name: "코요태", nameEn: "KOYOTE" }], album: { name: "A", release_date: "2006", image: null }, isrc: null, duration_ms: 234000 }],
    { title: "거짓말도 보여요", artist: "OH MY GIRL" },
  );
  check("Spotify 위젯 검색: 코요태(KOYOTE) 제외", spWrong, null);

  const spRight = pickSpotifyWidgetTrack(
    [{ id: "sp-omg", name: "거짓말도 보여요", artists: [{ id: "ao", name: "오마이걸", nameEn: "OH MY GIRL" }], album: { name: "B", release_date: "2016", image: null }, isrc: null, duration_ms: 238000 }],
    { title: "거짓말도 보여요", artist: "OH MY GIRL" },
  );
  check("Spotify 위젯 검색: 오마이걸(OH MY GIRL) 채택", spRight?.id, "sp-omg");

  // 잘못된 곡이 거절된 카드(preview=null, cover=undefined)는 프로필에도 잘못된 표지가 기록되지 않음
  const cleanInput = songInputFromCard({
    id: "rec-omg",
    title: "거짓말도 보여요",
    artist: "OH MY GIRL",
    primaryArtist: "omg-id",
    via: [{ personId: "omg-id", name: "OH MY GIRL", originRole: "노래", role: "노래", fromTitle: "Celebrate" }],
    preview: null,
  });
  check("오매칭 거절 카드: 프로필 저장 cover는 null", cleanInput.cover, null);

  // [5] 이유 문장 조사 확인
  check("조사: Ryan S. Jhun → 이", josaIga("Ryan S. Jhun"), "이");
  check("조사: OH MY GIRL → 이", josaIga("OH MY GIRL"), "이");
  check("조사: Kenzie → 가", josaIga("Kenzie"), "가");
  check("조사: 황현 → 이", josaIga("황현"), "이");
  check("조사: 제휘 → 가", josaIga("제휘"), "가");
}

// ── [me-1203] likes·더 좋아요, 담은 곡 제외 설정, 패널 목록 필터·표지 중복 제거, 재생 시간 누적 ──
{
  // 1) likes & Top 5 정렬 (likes → 재생 시간 → 다시 듣기)
  const song1: ProfileSongInput = {
    id: "like-1",
    title: "곡1",
    artist: "가수A",
    isrc: "KRA0001",
    makers: [{ id: "m1", name: "작곡가1", roles: ["작곡"] }],
    singers: [{ id: "sa", name: "가수A" }],
  };
  const song2: ProfileSongInput = {
    id: "like-2",
    title: "곡2",
    artist: "가수B",
    isrc: "KRA0002",
    makers: [{ id: "m1", name: "작곡가1", roles: ["작곡"] }],
    singers: [{ id: "sb", name: "가수B" }],
  };

  let st = emptyProfileState("u_likes", 1000);
  st = recordKeepSong(st, song1, { addLikeIfAlreadyKept: true, at: 1100 });
  check("처음 담기: likes = 1", st.songs["like-1"]?.likes, 1);
  st = recordKeepSong(st, song1, { addLikeIfAlreadyKept: true, at: 1200 });
  st = recordKeepSong(st, song1, { addLikeIfAlreadyKept: true, at: 1300 });
  check("더 좋아요 2회: likes = 3, totals.kept는 중복 증가 없이 1", [st.songs["like-1"]?.likes, st.totals.kept, st.people["m1"]?.keptSongs], [3, 1, 1]);

  st = recordKeepSong(st, song2, { addLikeIfAlreadyKept: true, at: 1400 });
  st = recordPlaySong(st, song2, { playMs: 60_000, countPlay: true, at: 1500 });
  // song2가 재생 시간(60s)이 더 길어도 likes=3인 song1이 Top 5 1위
  const topByLikes = computeTopLists(st, 5);
  check("Top 5 곡: likes(3 > 1)가 재생 시간보다 우선", topByLikes.songs.map((x) => `${x.id}:${x.likes}`), ["like-1:3", "like-2:1"]);

  // 2) "이미 담은 곡도 디깅에 보여주기" 설정 및 후보 필터
  st = recordProfileSettings(st, { showKeptInDig: false });
  check("설정 기본 꺼짐: showKeptInDig=false", st.settings?.showKeptInDig, false);
  const keptIds = new Set(["like-1"]);
  const keptIsrcs = new Set(["KRA0001"]);
  check(
    "담은 곡 제외 설정 꺼짐(기본): ID 일치 후보 제외",
    isBlockedByKeptFilter({ id: "like-1" }, { showKept: false, keptIds, keptIsrcs }),
    true,
  );
  check(
    "담은 곡 제외 설정 꺼짐(기본): ISRC 일치 다른 녹음도 제외",
    isBlockedByKeptFilter({ id: "other-rec", isrc: "kra0001" }, { showKept: false, keptIds, keptIsrcs }),
    true,
  );
  check(
    "담은 곡 제외 설정 켜짐: 담은 곡도 후보 허용",
    isBlockedByKeptFilter({ id: "like-1", isrc: "KRA0001" }, { showKept: true, keptIds, keptIsrcs }),
    false,
  );

  // 3) 역할 필터(만든 사람 / 부른 사람 / 전체) & 쉽게 보기 같은 앨범 표지 중복 제거
  const easyMakers = computeEasyPeople(st, 30, "maker");
  const easySingers = computeEasyPeople(st, 30, "singer");
  check("역할 필터(만든 사람): 작곡가1만 포함", easyMakers.map((p) => p.id), ["m1"]);
  check("역할 필터(부른 사람): 가수A·가수B만 포함", easySingers.map((p) => p.id).sort(), ["sa", "sb"]);

  const dedupedCovers = dedupeAlbumCovers([
    { id: "s1", cover: "https://img/a.jpg", releaseGroupId: "rg-1" },
    { id: "s2", cover: "https://img/a.jpg", releaseGroupId: "rg-2" }, // 같은 cover URL 중복
    { id: "s3", cover: "https://img/b.jpg", releaseGroupId: "rg-1" }, // 같은 releaseGroupId 중복
    { id: "s4", cover: "https://img/c.jpg", releaseGroupId: "rg-3" },
  ]);
  check("쉽게 보기 표지 띠: 같은 앨범(cover 또는 releaseGroup) 한 장만", dedupedCovers.map((x) => x.id), ["s1", "s4"]);

  // 4) 패널 "다른 곡" 필터 (색인 작품 대표 녹음 & Spotify 가수 곡 + 이미 담은 곡 표시)
  const keptLookup = buildKeptSongLookup([{ id: "like-1", title: "곡1", artist: "가수A", isrc: "KRA0001" }]);
  const makerOthers = selectMakerWorksFromIndex(
    [
      { wid: "w1", code: "C", work: { t: "곡1", c: [], r: { id: "like-1", t: "곡1", a: "가수A", i: "KRA0001" } } },
      { wid: "w2", code: "C", work: { t: "새노래 (Inst.)", c: [], r: { id: "r-inst", t: "새노래 (Inst.)", a: "가수A" } } },
      { wid: "w3", code: "O", work: { t: "비핵심역할곡", c: [], r: { id: "r-other", t: "비핵심역할곡", a: "가수A" } } },
      { wid: "w4", code: "L", work: { t: "새노래", c: [], r: { id: "r-new", t: "새노래", a: "가수A", i: "KRA0099" } } },
    ],
    keptLookup,
    20,
  );
  check(
    "패널 만든 사람 다른 곡: 반주·비핵심 제외, 이미 담은 곡 표시",
    makerOthers.map((x) => `${x.id}:${x.alreadyKept}`),
    ["like-1:true", "r-new:false"],
  );

  const singerOthers = selectSingerTracksFromSpotify(
    [
      { id: "t1", name: "곡1", duration_ms: 200_000, artists: [{ id: "sp-a", name: "가수A" }], album: { name: "A", release_date: "2024-01-01", image: null }, isrc: "KRA0001" },
      { id: "t2", name: "곡1 (Inst.)", duration_ms: 200_000, artists: [{ id: "sp-a", name: "가수A" }], album: { name: "A", release_date: "2024-01-01", image: null }, isrc: "KRA0002" },
      { id: "t3", name: "남의곡", duration_ms: 200_000, artists: [{ id: "sp-other", name: "다른가수" }], album: { name: "B", release_date: "2024-01-01", image: null }, isrc: "KRA0003" },
      { id: "t4", name: "신곡", duration_ms: 210_000, artists: [{ id: "sp-a", name: "가수A" }], album: { name: "C", release_date: "2024-05-01", image: null }, isrc: "KRA0004" },
    ],
    "가수A",
    keptLookup,
    { spotifyArtistId: "sp-a", limit: 20 },
  );
  check(
    "패널 가수 다른 곡: 가수ID 불일치·반주 제외, 이미 담은 곡 표시",
    singerOthers.map((x) => `${x.id}:${x.alreadyKept}`),
    ["sp:t1:true", "sp:t4:false"],
  );

  // 5) 재생 시간 누적 점검 (중간 버퍼링 playing 재발생, 일시정지, 탭 숨김 checkpoint, 끝까지 재생 ended)
  const events: Array<{ key: string; ms: number; first: boolean }> = [];
  const tracker = new AudioSegmentTracker((key, ms, first) => events.push({ key, ms, first }));

  // 시나리오 A: 0초에 시작 → 25초에 버퍼링 후 playing 재발생 → 30초에 ended (기존엔 앞 25초가 날아가 5초만 남던 버그)
  tracker.startOrResume("song-30s", 0, 1000);
  tracker.updateTime("song-30s", 25);
  tracker.startOrResume("song-30s", 25, 26_000); // 중간 playing 재발생!
  tracker.updateTime("song-30s", 30);
  tracker.flush(30, 31_000); // ended 시점(또는 카드 넘김)
  tracker.resetPlayCount();
  const sumA = events.filter((e) => e.key === "song-30s").reduce((s, e) => s + e.ms, 0);
  const firstCountA = events.filter((e) => e.key === "song-30s" && e.first).length;
  check("재생 시간 누적: 중간 버퍼링(25s) 후 끝까지 재생(30s)해도 30,000ms 전부 합산", sumA, 30_000);
  check("재생 횟수: 한 번 재생 중 두 구간으로 나뉘어도 plays 증가는 1회", firstCountA, 1);

  // 시나리오 B: 끝까지 들은 뒤 다시 재생 → 탭 숨김(checkpoint 12s) → 이어서 듣고 카드 넘김(flush 20s)
  tracker.startOrResume("song-30s", 0, 40_000);
  tracker.updateTime("song-30s", 12);
  tracker.checkpoint(12, 52_000); // 탭 숨김 시 중간 정산
  tracker.updateTime("song-30s", 20);
  tracker.flush(20, 60_000); // 카드 넘김(stop)
  const totalAfterReplay = events.filter((e) => e.key === "song-30s").reduce((s, e) => s + e.ms, 0);
  const totalPlays = events.filter((e) => e.key === "song-30s" && e.first).length;
  check("재생 시간 누적: 재재생 + 탭 숨김(12s) + 넘김(8s) 합산 = 총 50,000ms", totalAfterReplay, 50_000);
  check("다시 듣기 횟수: 끝까지 들은 뒤 재재생 시 plays=2", totalPlays, 2);

  // 프로필 상태에 누적 반영 확인 (songs.playMs, totals.playMs, people.playMs)
  let playState = emptyProfileState("u_play", Date.UTC(2026, 11, 2));
  playState = mergeNoteItemsIntoProfile(
    playState,
    [{ id: "old-note", title: "예전노트곡", artist: "가수X", people: [{ id: "mx", name: "작곡X", role: "작곡" }], addedAt: 1000 }],
    { now: Date.UTC(2026, 11, 2) },
  ).state;
  check("예전 노트 병합 곡: fromLegacyNote=true, playMs=0", [playState.songs["old-note"]?.fromLegacyNote, playState.totals.playMs], [true, 0]);
  check("재생 기록 시점 안내: legacyNoPlayCount=1", playTrackedSince(playState).legacyNoPlayCount, 1);

  for (const ev of events.filter((e) => e.key === "song-30s")) {
    playState = recordPlaySong(playState, song1, { playMs: ev.ms, countPlay: ev.first, at: Date.UTC(2026, 11, 3) });
  }
  check("프로필 playMs 누적: songs.playMs=50000, totals.playMs=50000, people.playMs=50000", [
    playState.songs["like-1"]?.playMs,
    playState.totals.playMs,
    playState.people["m1"]?.playMs,
  ], [50_000, 50_000, 50_000]);
}

// ── [sound-1203] 5차원 거리·유사도, 데이터 기반 기준값(0.23/0.35), 모드 판정 사례 ──
{
  const mkF = (p: Partial<AudioFeatures>): AudioFeatures => ({
    energy: 0.5,
    valence: 0.5,
    danceability: 0.5,
    acousticness: 0.2,
    tempo: 120,
    instrumentalness: 0,
    speechiness: 0.03,
    liveness: 0.1,
    loudness: -6,
    key: 0,
    mode: 1,
    ...p,
  });

  // 1) tempo 정규화 (60~180 BPM → 0~1, 범위 밖 자름) 및 5차원 벡터 확인
  check("normTempo: 60→0, 120→0.5, 180→1, 범위 밖 자름", [
    normTempo(40),
    normTempo(60),
    normTempo(120),
    normTempo(180),
    normTempo(210),
  ], [0, 0, 0.5, 1, 1]);
  check("featureVector: 5개 특성만 사용", featureVector(mkF({})).length, 5);
  check(
    "제외 특성(instrumentalness·speechiness·liveness·loudness) 변화는 거리에 영향 없음",
    soundDistance(
      mkF({ instrumentalness: 0, speechiness: 0.02, liveness: 0.05, loudness: -4 }),
      mkF({ instrumentalness: 0.9, speechiness: 0.8, liveness: 0.95, loudness: -30 }),
    ),
    0,
  );

  // 2) 기존 실측 사례 (Love Is Lonely 기준 Crazy for You, I Should Be a Bird)
  const loveIsLonely = mkF({ energy: 0.814, valence: 0.528, danceability: 0.662, acousticness: 0.0527, tempo: 127.949 });
  const crazyForYou = mkF({ energy: 0.522, valence: 0.432, danceability: 0.638, acousticness: 0.447, tempo: 137.977 });
  const bird = mkF({ energy: 0.324, valence: 0.448, danceability: 0.54, acousticness: 0.773, tempo: 155.494 });

  check("Love Is Lonely ↔ Crazy for You: 거리 0.2269, 매우 비슷", [
    Number(soundDistance(loveIsLonely, crazyForYou).toFixed(4)),
    simLevel(loveIsLonely, crazyForYou),
  ], [0.2269, "매우 비슷"]);
  check("Love Is Lonely ↔ I Should Be a Bird: 거리 0.4081(>0.35), 다른 분위기", [
    Number(soundDistance(loveIsLonely, bird).toFixed(4)),
    Number(similarity(loveIsLonely, bird).toFixed(4)),
    simLevel(loveIsLonely, bird),
  ], [0.4081, 0.5919, "다른 분위기"]);

  // 3) 기준값 경계 (하위 20% = 0.23 / 하위 50% = 0.35)
  check("SOUND 기준값: SIM_VERY=0.77, SIM_SIMILAR=0.65", [SOUND.SIM_VERY, SOUND.SIM_SIMILAR], [0.77, 0.65]);
  const base50 = mkF({ energy: 0.5, valence: 0.5, danceability: 0.5, acousticness: 0.5, tempo: 120 });
  check("거리 0.20 (<=0.23) → 매우 비슷", simLevel(base50, mkF({ energy: 0.7, valence: 0.7, danceability: 0.7, acousticness: 0.7, tempo: 144 })), "매우 비슷");
  check("거리 0.30 (0.23<d<=0.35) → 비슷", simLevel(base50, mkF({ energy: 0.8, valence: 0.8, danceability: 0.8, acousticness: 0.8, tempo: 156 })), "비슷");
  check("거리 0.40 (>0.35) → 다른 분위기", simLevel(base50, mkF({ energy: 0.9, valence: 0.9, danceability: 0.9, acousticness: 0.9, tempo: 168 })), "다른 분위기");

  // 4) modeMatch 새 기준 (더 신나게 energy +0.08, 더 잔잔하게 energy -0.08 또는 acousticness +0.10)
  check("modeMatch energetic: +0.08 이상만 일치", [
    modeMatch("energetic", base50, mkF({ energy: 0.58 })),
    modeMatch("energetic", base50, mkF({ energy: 0.57 })),
  ], [true, false]);
  check("modeMatch calm: energy -0.08 또는 acousticness +0.10", [
    modeMatch("calm", base50, mkF({ energy: 0.42, acousticness: 0.5 })),
    modeMatch("calm", base50, mkF({ energy: 0.5, acousticness: 0.6 })),
    modeMatch("calm", base50, mkF({ energy: 0.45, acousticness: 0.55 })),
  ], [true, true, false]);
  check("modeMatch similar/new: I Should Be a Bird는 new=true, similar=false", [
    modeMatch("similar", loveIsLonely, bird),
    modeMatch("new", loveIsLonely, bird),
  ], [false, true]);

  // 5) soundDiff tempo (60~180 BPM 정규화 0.15 = 18 BPM 기준)
  check("soundDiff: +20 BPM(>=18 BPM) → 더 빠른", soundDiff(base50, mkF({ energy: 0.5, valence: 0.5, danceability: 0.5, acousticness: 0.5, tempo: 140 })), ["더 빠른"]);
}

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
