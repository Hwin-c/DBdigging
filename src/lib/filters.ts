/**
 * 추천 후보·미리듣기 결과 제목 규칙.
 * - 반주 버전(inst, instrumental, karaoke, MR, 반주)은 후보에서 뺀다
 * - 언어·리믹스 등 버전 녹음은 같은 작품의 원곡이 있으면 대표로 쓰지 않는다
 * - 미리듣기·표지 검색 결과는 원곡과 버전 표기가 같고 길이가 비슷할 때만 쓴다 (matchesRecording)
 * - 노래가 아닌 트랙(짧은 말소리, 홍보·부틀렉만, Spokenword 등)과 발매 전 녹음은 카드 후보에서 뺀다
 * scripts/build_index.py에 같은 규칙이 Python으로 있다. 바꿀 때는 둘 다 바꾸고 scripts/test_filters.mts를 돌린다.
 */

/** 반주 표기 (영문은 단어 단위). "MR"은 별도 규칙 */
const BACKING_WORDS = /(^|[^\p{L}\p{N}])(inst\.?|instrumental|karaoke|off ?vocal)(?=$|[^\p{L}\p{N}])/iu;
const BACKING_KO = /반주|노래방/;
/**
 * MR 반주 표기.
 * - 대문자 "MR" 단어: "Song (MR)", "Song - MR", "MR ver."
 * - 괄호 안의 mr (대소문자 무관): "(Mr)", "[mr ver.]"
 * - 제외: "Mr. Chu", "Mr.Mr."처럼 점이 붙은 경우, "Mr Brightside"처럼 문장 속 단어
 */
const MR_UPPER = /(^|[^\p{L}\p{N}])MR(?![.\p{L}\p{N}])/u;
const MR_IN_BRACKETS = /[([{（【「『［][^)\]}）】」』］]*\bmr\b(?!\.)[^)\]}）】」』］]*[)\]}）】」』］]/i;

/** 괄호 (반각·전각): ( ) [ ] { } （ ） 【 】 「 」 『 』 ［ ］ */
const BRACKETS = /[([{（【「『［][^)\]}）】」』］]*[)\]}）】」』］]/g;
/** 물결로 감싼 표기: "～ver.～", "~Japanese ver.~" */
const WAVES = /[～~〜]([^～~〜]+)[～~〜]/g;
/** 제목 끝 하이픈으로 감싼 표기: "Birthday Wish -Japanese ver.-" */
const HYPHEN_TAIL = /(?:^|\s)-([^-]+)-\s*$/;
/** 괄호 없이 끝에 붙은 언어 버전: "Song Japanese Version", "Song Jpn Ver." */
const PLAIN_LANG_TAIL =
  /\s((?:japanese|jpn|jp|english|eng|chinese|chn|mandarin|korean|kor|spanish|thai)\s+ver(?:\.|sion)?)\s*$/i;
/** " - " 뒤 부분 */
const DASH = /\s[-–—]\s/;

/** 제목에서 버전 표기가 붙는 자리: 괄호, 물결, 끝의 -…-, 끝의 언어 버전, " - " 뒤 */
function titleSuffix(title: string): string {
  const parts: string[] = [];
  for (const m of title.matchAll(BRACKETS)) parts.push(m[0]);
  for (const m of title.matchAll(WAVES)) parts.push(m[1]);
  const h = title.match(HYPHEN_TAIL);
  if (h) parts.push(h[1]);
  const pl = title.match(PLAIN_LANG_TAIL);
  if (pl) parts.push(pl[1]);
  parts.push(title.split(DASH).slice(1).join(" "));
  return parts.join(" ");
}

/** 버전 표기를 모두 지운 제목 (결과 제목 비교용) */
export function baseTitle(title: string): string {
  return title
    .replace(BRACKETS, " ")
    .replace(WAVES, " ")
    .replace(HYPHEN_TAIL, " ")
    .replace(PLAIN_LANG_TAIL, " ")
    .split(DASH)[0]
    .trim();
}

export function isBackingTrack(title: string, disambiguation = ""): boolean {
  // 제목 본문 단어("Karaoke Night")는 보지 않고, 버전 표기 자리와 disambiguation만 본다
  const text = `${titleSuffix(title)} ${disambiguation}`;
  return (
    BACKING_WORDS.test(text) ||
    BACKING_KO.test(text) ||
    MR_UPPER.test(title) ||
    MR_UPPER.test(disambiguation) ||
    MR_IN_BRACKETS.test(title) ||
    /^mr$/i.test(disambiguation.trim())
  );
}

/** 제목에 " / "로 여러 곡이 이어진 메들리 ("Deja Vu / Rude Love / Cash Me Out", "4 Walls / Papi (Live)") */
export function isMedleyTitle(title: string): boolean {
  return /\s\/\s/.test(title);
}

/** 원곡이 아닌 버전 표기: 언어 버전, 리믹스, 라이브, 어쿠스틱, 편집본 등 */
const VERSION_WORDS =
  /(^|[^\p{L}\p{N}])(ver\.?|version|remix|remixed|mix|edit|live|acoustic|demo|sped ?up|slowed|japanese|jpn|english|eng|chinese|chn|mandarin|korean|kor|spanish|thai|reprise|rearranged|bonus)(?=$|[^\p{L}\p{N}])/iu;
const VERSION_KO = /버전|리믹스|라이브|일본어|영어|중국어|한국어/;

/** 버전 표기 자리와 disambiguation에서 버전 표기를 찾는다 (제목 본문 단어는 보지 않음) */
export function isVersionRecording(title: string, disambiguation = ""): boolean {
  const text = `${titleSuffix(title)} ${disambiguation}`;
  return VERSION_WORDS.test(text) || VERSION_KO.test(text);
}

/* ───────────── 미리듣기·표지 결과 고르기 ───────────── */

/** 버전 표기 → 비교용 종류. 같은 종류끼리만 같은 버전으로 본다 */
const TAG_RULES: Array<[RegExp, string]> = [
  [/(^|[^\p{L}\p{N}])(inst\.?|instrumental|karaoke|off ?vocal)(?=$|[^\p{L}\p{N}])|반주|노래방/iu, "inst"],
  [/(^|[^\p{L}\p{N}])(japanese|jpn|jp)(?=$|[^\p{L}\p{N}])|일본어/iu, "ja"],
  [/(^|[^\p{L}\p{N}])(english|eng)(?=$|[^\p{L}\p{N}])|영어/iu, "en"],
  [/(^|[^\p{L}\p{N}])(chinese|chn|mandarin)(?=$|[^\p{L}\p{N}])|중국어/iu, "zh"],
  [/(^|[^\p{L}\p{N}])(korean|kor)(?=$|[^\p{L}\p{N}])|한국어/iu, "ko"],
  [/(^|[^\p{L}\p{N}])(spanish)(?=$|[^\p{L}\p{N}])/iu, "es"],
  [/(^|[^\p{L}\p{N}])(thai)(?=$|[^\p{L}\p{N}])/iu, "th"],
  [/(^|[^\p{L}\p{N}])(remix|remixed|mix)(?=$|[^\p{L}\p{N}])|리믹스/iu, "remix"],
  [/(^|[^\p{L}\p{N}])live(?=$|[^\p{L}\p{N}])|라이브/iu, "live"],
  [/(^|[^\p{L}\p{N}])acoustic(?=$|[^\p{L}\p{N}])|어쿠스틱/iu, "acoustic"],
  [/(^|[^\p{L}\p{N}])edit(?=$|[^\p{L}\p{N}])/iu, "edit"],
  [/(^|[^\p{L}\p{N}])demo(?=$|[^\p{L}\p{N}])/iu, "demo"],
  [/(^|[^\p{L}\p{N}])(sped ?up|nightcore)(?=$|[^\p{L}\p{N}])/iu, "sped"],
  [/(^|[^\p{L}\p{N}])slowed(?=$|[^\p{L}\p{N}])/iu, "slowed"],
  [/(^|[^\p{L}\p{N}])reprise(?=$|[^\p{L}\p{N}])/iu, "reprise"],
];

/** 제목·disambiguation의 버전 종류 (예: "Birthday Wish -Japanese ver.-" → {ja}, "My sea (Inst.)" → {inst}) */
export function versionTags(title: string, disambiguation = ""): Set<string> {
  const text = `${titleSuffix(title)} ${disambiguation}`;
  const tags = new Set<string>();
  for (const [re, tag] of TAG_RULES) if (re.test(text)) tags.add(tag);
  if (MR_UPPER.test(title) || MR_IN_BRACKETS.test(title)) tags.add("inst");
  return tags;
}

/** 원곡과 결과의 버전 종류가 같은지: 원곡에 없는 버전 표기가 결과에 있거나, 원곡의 버전 표기가 결과에 없으면 다르다 */
export function sameVersion(wantTitle: string, gotTitle: string, wantDisambiguation = ""): boolean {
  const a = versionTags(wantTitle, wantDisambiguation);
  const b = versionTags(gotTitle);
  return a.size === b.size && [...a].every((t) => b.has(t));
}

/** 미리듣기 결과 길이가 MusicBrainz 녹음 길이와 이 이상 다르면 다른 녹음으로 본다 (초) */
export const LENGTH_TOLERANCE_S = 5;

/** 길이 검사: 둘 다 알 때만. 모르면 통과 */
export function lengthMatches(wantMs: number | null | undefined, gotMs: number | null | undefined): boolean {
  if (!wantMs || !gotMs) return true;
  return Math.abs(wantMs - gotMs) <= LENGTH_TOLERANCE_S * 1000;
}

/**
 * 미리듣기·표지 결과를 이 녹음으로 써도 되는지.
 * - 버전 종류가 같아야 한다 (sameVersion)
 * - 길이를 둘 다 알면 차이가 LENGTH_TOLERANCE_S 이하
 * 제목 본문 비교는 부르는 쪽에서 한다 (ISRC 조회는 다른 언어 제목이 올 수 있어 제목 본문을 보지 않는다)
 */
export function matchesRecording(
  want: { title: string; lengthMs?: number | null; disambiguation?: string },
  got: { title: string; lengthMs?: number | null },
): boolean {
  return sameVersion(want.title, got.title, want.disambiguation) && lengthMatches(want.lengthMs, got.lengthMs);
}

/* ───────────── 노래가 아닌 트랙·발매 전 녹음 ───────────── */

export const NON_SONG = {
  /** 길이를 알면 이보다 짧은 트랙은 노래로 보지 않는다 (말소리·인트로 조각) */
  MIN_LENGTH_MS: 60_000,
  /** 이 발매 상태로만 나온 녹음은 뺀다 (Official 발매가 하나도 없을 때) */
  PROMO_STATUSES: ["Promotion", "Bootleg"],
  /** release-group 부가 유형이 이것뿐인 녹음은 뺀다 */
  SECONDARY_TYPES: ["Spokenword", "Interview", "Audiobook"],
} as const;

/**
 * 노래가 아닌 트랙인지.
 * - 길이를 알면 MIN_LENGTH_MS 미만
 * - 발매 상태를 알면 Official 없이 Promotion·Bootleg로만 나옴
 * - 발매마다 release-group 부가 유형을 알면, 모든 발매가 Spokenword·Interview·Audiobook 중 하나를 가짐
 */
export function isNonSong(r: {
  lengthMs?: number | null;
  statuses?: Array<string | null | undefined>;
  secondaryTypes?: string[][];
}): boolean {
  if (r.lengthMs && r.lengthMs < NON_SONG.MIN_LENGTH_MS) return true;
  const st = (r.statuses ?? []).filter((s): s is string => !!s);
  if (st.length && !st.includes("Official") && st.every((s) => (NON_SONG.PROMO_STATUSES as readonly string[]).includes(s)))
    return true;
  const types = r.secondaryTypes ?? [];
  if (types.length && types.every((t) => t.some((x) => (NON_SONG.SECONDARY_TYPES as readonly string[]).includes(x))))
    return true;
  return false;
}

/** 오늘 날짜 (YYYY-MM-DD, 이 기기 시간대) */
export function todayIso(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/**
 * 첫 발매일이 오늘보다 늦은(아직 발매 전) 녹음인지. 날짜를 모르면 false.
 * 정밀도가 낮은 날짜는 그 기간의 첫날로 본다 ("2026" → 2026-01-01: 올해 안이면 이미 나온 것으로 본다)
 */
export function isUnreleased(firstReleaseDate: string | null | undefined, today = todayIso()): boolean {
  const d = (firstReleaseDate ?? "").trim();
  if (!/^\d{4}/.test(d)) return false;
  const start = d.length === 4 ? `${d}-01-01` : d.length === 7 ? `${d}-01` : d.slice(0, 10);
  return start > today;
}

/* ───────────── 가수 칩 ───────────── */

/** 가수 표기를 나눌 때 쓰는 연결 표현 (MusicBrainz joinphrase에 흔한 것) */
const ARTIST_JOIN = /\s+(?:feat\.?|ft\.?|featuring|with|x|×|vs\.?)\s+|\s*(?:,|&|＆|、)\s*/i;

/**
 * 가수 칩: "IU feat. DEAN" → ["IU", "DEAN"].
 * - credits(MusicBrainz artist-credit 이름 목록)를 알면 그대로 쓴다
 * - 모르면 count(artist-credit 수)만큼만 나눈다. count가 1이면 "Earth, Wind & Fire"처럼 그룹명 안의 &·쉼표는 나누지 않는다
 * - 둘 다 모르면 나누지 않는다
 */
export function artistChips(text: string, opts: { credits?: string[]; count?: number } = {}): string[] {
  const credits = (opts.credits ?? []).map((s) => s.trim()).filter(Boolean);
  if (credits.length) return [...new Set(credits)];
  const n = opts.count ?? 1;
  if (n <= 1) return [text.trim()];
  const parts = text.split(ARTIST_JOIN).map((s) => s.trim()).filter(Boolean);
  return parts.length === n ? parts : [text.trim()];
}

/* ───────────── 가수 이름 일치 (미리듣기·표지·위젯 제목 검색 검증) ───────────── */

const normArtistLoose = (s: string) => s.toLowerCase().normalize("NFKC").replace(/[\s\p{P}\p{S}]+/gu, "");

const CHO = ["g", "kk", "n", "d", "tt", "l", "m", "b", "pp", "s", "ss", "", "j", "jj", "ch", "k", "t", "p", "h"];
const JUNG = [
  "a", "ae", "ya", "yae", "eo", "e", "yeo", "ye", "o", "wa", "wae", "oe", "yo",
  "u", "wo", "we", "wi", "yu", "eu", "ui", "i",
];
const JONG = [
  "", "k", "k", "k", "n", "n", "n", "t", "l", "l", "l", "l", "l", "l", "l", "l",
  "m", "p", "p", "t", "t", "ng", "t", "t", "k", "t", "p", "t",
];

function hangulToLatin(s: string): string {
  let out = "";
  for (const ch of s) {
    const code = ch.charCodeAt(0) - 0xac00;
    if (code >= 0 && code < 11172) {
      const cho = Math.floor(code / 588);
      const jung = Math.floor((code % 588) / 28);
      const jong = code % 28;
      out += CHO[cho] + JUNG[jung] + JONG[jong];
    } else {
      out += ch;
    }
  }
  return out;
}

function phoneticKey(s: string): string {
  return hangulToLatin(s)
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[^a-z0-9]/g, "")
    .replace(/ph/g, "p")
    .replace(/th/g, "t")
    .replace(/ck|q|c/g, "k")
    .replace(/f/g, "p")
    .replace(/v/g, "b")
    .replace(/z/g, "j")
    .replace(/r/g, "l")
    .replace(/w/g, "u")
    .replace(/oh/g, "o")
    .replace(/eu/g, "u")
    .replace(/eo|ae|oe/g, "e")
    .replace(/ui|ee|ea|y/g, "i")
    .replace(/oo|ou/g, "u")
    .replace(/h/g, "")
    .replace(/([a-z])\1+/g, "$1");
}

function editDist(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const tmp = dp[j];
      dp[j] = a[i - 1] === b[j - 1] ? prev : 1 + Math.min(prev, dp[j], dp[j - 1]);
      prev = tmp;
    }
  }
  return dp[n];
}

function artistTokenVariants(text: string): string[] {
  const out: string[] = [];
  const push = (s: string) => {
    const t = s.trim();
    if (t) out.push(t);
  };
  push(text);
  for (const part of text.split(ARTIST_JOIN)) {
    push(part);
    const m = part.match(/^(.*?)\s*[([]\s*([^)\]]+?)\s*[)\]]\s*$/);
    if (m) {
      push(m[1]);
      push(m[2]);
    }
  }
  return [...new Set(out)];
}

const hasHangul = (s: string) => /[\uac00-\ud7a3]/.test(s);
const hasLatin = (s: string) => /[a-z]/i.test(s);

function crossScriptArtistMatch(a: string, b: string): boolean {
  const cross = (hasHangul(a) && hasLatin(b) && !hasHangul(b)) || (hasHangul(b) && hasLatin(a) && !hasHangul(a));
  if (!cross) return false;
  const pa = phoneticKey(a);
  const pb = phoneticKey(b);
  if (pa.length < 3 || pb.length < 3) return false;
  if (pa === pb) return true;
  const ca = pa.replace(/[aeiou]/g, "");
  const cb = pb.replace(/[aeiou]/g, "");
  if (ca.length >= 3 && ca === cb) {
    return editDist(pa, pb) <= Math.ceil(Math.max(pa.length, pb.length) * 0.35);
  }
  return false;
}

/**
 * 제목·가수 검색 결과(iTunes, Deezer 검색, Spotify 위젯)의 가수가 찾는 가수와 일치하는지.
 * - 정규화 이름 완전 일치 (공백·문장부호·대소문자 무시, 다중 가수·괄호 별칭 분리)
 * - MusicBrainz 별칭 목록(wantAliases)과 일치
 * - 한글 ↔ 영문 외래어 표기(오마이걸 ↔ OH MY GIRL, 코요태 ↔ KOYOTE 등) 일치
 */
export function artistMatches(gotArtist: string, wantArtist: string, wantAliases: string[] = []): boolean {
  const gotRaw = artistTokenVariants(gotArtist);
  const wantRaw = [...artistTokenVariants(wantArtist), ...wantAliases.flatMap(artistTokenVariants)];
  const gotNorm = new Set(gotRaw.map(normArtistLoose).filter(Boolean));
  const wantNorm = new Set(wantRaw.map(normArtistLoose).filter(Boolean));
  if (!gotNorm.size || !wantNorm.size) return false;

  for (const g of gotNorm) {
    if (wantNorm.has(g)) return true;
  }
  for (const g of gotRaw) {
    for (const w of wantRaw) {
      if (crossScriptArtistMatch(g, w)) return true;
    }
  }
  return false;
}
