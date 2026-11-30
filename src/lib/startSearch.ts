/**
 * 시작 화면 검색.
 * 1) 중계 서버의 Spotify 검색 (lang=ko, match=artist). 가수가 질의와 맞는 결과는 위에, 나머지는 '다른 결과'
 * 2) 중계 서버가 실패(오류·429·5초 시간 초과)하거나 결과가 없으면 기존 MusicBrainz 검색
 * 곡을 고르면 ISRC로 MusicBrainz 녹음을 찾고(여러 개면 대표 녹음 규칙), 없으면 제목·가수 검색으로 찾는다.
 */
import { baseTitle, isBackingTrack, isVersionRecording, versionTags } from "./filters";
import { findRecordingByIsrc, normalizeTitle, searchRecordings, type SearchHit } from "./mb/api";
import { MbError } from "./mb/client";
import { ProxyError, spotifySearch, type SpotifyTrack } from "./proxy";

export type StartSearchResult =
  | { kind: "spotify"; matched: SpotifyTrack[]; others: SpotifyTrack[] }
  | { kind: "mb"; hits: SearchHit[]; fallback: boolean };

const norm = (s: string) => s.toLowerCase().normalize("NFKC").replace(/[\s\p{P}\p{S}]+/gu, "");

/** 발매일 정렬용 키 (없으면 맨 뒤, 연·월만 있으면 구체적인 날짜 뒤로) */
export function releaseSortKey(date: string | undefined): string {
  const s = (date ?? "").trim();
  if (!/^\d{4}/.test(s)) return "9999-99-99";
  return s.length === 4 ? `${s}-99-99` : s.length === 7 ? `${s}-99` : s.slice(0, 10);
}

function titleArtistKey(t: SpotifyTrack): string | null {
  const title = normalizeTitle(baseTitle(t.name)) || normalizeTitle(t.name);
  const artist = t.artists[0]?.id || norm(t.artists[0]?.name ?? "");
  if (!title || !artist) return null;
  const ver = [...versionTags(t.name)].sort().join(",");
  return `${title}|${ver}|${artist}`;
}

/**
 * 같은 곡 합치기: ISRC가 같거나 정규화 제목(+버전 종류)+첫 가수가 같으면 하나로 묶고,
 * 묶음 안에서 발매일이 가장 이른 곡을 대표로 쓴다 (순서는 묶음이 처음 나온 위치 유지).
 */
export function dedupeSpotifyTracks(items: SpotifyTrack[]): SpotifyTrack[] {
  type Group = { isrcs: Set<string>; keys: Set<string>; members: Array<{ t: SpotifyTrack; idx: number }> };
  const groups: Group[] = [];
  items.forEach((t, idx) => {
    const isrc = t.isrc?.trim().toUpperCase() || null;
    const key = titleArtistKey(t);
    const g = groups.find((x) => (isrc && x.isrcs.has(isrc)) || (key && x.keys.has(key)));
    if (g) {
      if (isrc) g.isrcs.add(isrc);
      if (key) g.keys.add(key);
      g.members.push({ t, idx });
    } else {
      groups.push({
        isrcs: new Set(isrc ? [isrc] : []),
        keys: new Set(key ? [key] : []),
        members: [{ t, idx }],
      });
    }
  });
  return groups.map(
    (g) =>
      [...g.members].sort(
        (a, b) => releaseSortKey(a.t.album.release_date).localeCompare(releaseSortKey(b.t.album.release_date)) || a.idx - b.idx,
      )[0].t,
  );
}

const COVER_PATTERNS: RegExp[] = [
  /피아노/i,
  /오르골/i,
  /반주|노래방/i,
  /piano/i,
  /(^|[^\p{L}\p{N}])bgm(?=$|[^\p{L}\p{N}])/iu,
  /lullaby/i,
  /music\s*box/i,
  /(^|[^\p{L}\p{N}])cover(?=$|[^\p{L}\p{N}])/iu,
  /instrumental/i,
  /karaoke/i,
  /noraebang/i,
];

/** 대괄호 버전 표기 (예: "밤편지 [피아노]"). feat·OST 표기는 제외 */
const BRACKET_TAG = /[[【「『［](?![^\]】」』］]*(?:\b(?:feat|ft|with|prod|ost)\b|original\s+sound))[^\]】」』］]+[\]】」』］]/i;

/**
 * 피아노·BGM·오르골·커버·반주 또는 버전 표기 곡인지 (질의 자체에 그 단어가 없을 때만 '다른 결과'로 접는다)
 */
export function isCoverOrVersionTrack(t: SpotifyTrack, q = ""): boolean {
  const hay = [t.name, t.album.name, ...t.artists.flatMap((a) => [a.name, a.nameEn ?? ""])].join(" ");
  if (COVER_PATTERNS.some((re) => re.test(hay) && !re.test(q))) return true;
  if (isBackingTrack(t.name) && !isBackingTrack(q)) return true;
  if (isVersionRecording(t.name) && !isVersionRecording(q)) return true;
  if (BRACKET_TAG.test(t.name) && !BRACKET_TAG.test(q)) return true;
  return false;
}

/** 질의에 결과 가수 이름이 들어 있는지: 한글·영문 표기(name, nameEn) 둘 다 (중계 서버 match=artist와 같은 규칙) */
export function artistInQuery(t: SpotifyTrack, q: string): boolean {
  const nq = norm(q);
  return t.artists.some((a) =>
    [a.name, a.nameEn].some((n) => {
      const na = norm(n ?? "");
      return na.length >= 2 && nq.includes(na);
    }),
  );
}

/** 결과 제목이 질의와 같은 곡인지 (버전 표기를 지운 제목끼리) */
export function titleIsQuery(t: SpotifyTrack, q: string): boolean {
  const a = normalizeTitle(baseTitle(t.name));
  return !!a && a === normalizeTitle(baseTitle(q));
}

/**
 * Spotify 검색 결과 정리:
 * 1) 같은 곡 합치기 (가장 이른 발매 대표)
 * 2) 질의에 가수가 있으면 그 가수 곡(커버·버전 제외 우선)을 위에, 제목이 질의에 든 곡 먼저
 * 3) 질의에 가수가 없으면 제목이 같은 비커버·비버전 곡을 가장 이른 발매 순으로 맨 위에, 커버·버전·나머지는 '다른 결과'로 접기
 */
export function organizeSpotifyResults(items: SpotifyTrack[], q: string): { matched: SpotifyTrack[]; others: SpotifyTrack[] } {
  const deduped = dedupeSpotifyTracks(items);
  const nq = norm(q);
  const inQuery = (t: SpotifyTrack) => {
    const nt = normalizeTitle(baseTitle(t.name));
    return !!nt && nq.includes(nt);
  };

  const artistAll = deduped.filter((t) => artistInQuery(t, q));
  if (artistAll.length) {
    const clean = artistAll.filter((t) => !isCoverOrVersionTrack(t, q));
    const pool = clean.length ? clean : artistAll;
    const matched = [...pool.filter(inQuery), ...pool.filter((t) => !inQuery(t))];
    const set = new Set(matched);
    return { matched, others: deduped.filter((t) => !set.has(t)) };
  }

  // 질의에 가수가 없을 때: 제목이 같은 원곡 중 가장 이른 발매를 맨 위에
  const exactClean = deduped
    .filter((t) => titleIsQuery(t, q) && !isCoverOrVersionTrack(t, q))
    .sort((a, b) => releaseSortKey(a.album.release_date).localeCompare(releaseSortKey(b.album.release_date)));
  if (exactClean.length) {
    const set = new Set(exactClean);
    return { matched: exactClean, others: deduped.filter((t) => !set.has(t)) };
  }

  const anyClean = deduped.filter((t) => !isCoverOrVersionTrack(t, q));
  if (anyClean.length) {
    const set = new Set(anyClean);
    return { matched: anyClean, others: deduped.filter((t) => !set.has(t)) };
  }
  return { matched: deduped, others: [] };
}

export async function startSearch(q: string): Promise<StartSearchResult> {
  try {
    const items = await spotifySearch(q);
    if (items.length) {
      return { kind: "spotify", ...organizeSpotifyResults(items, q) };
    }
  } catch (e) {
    if (!(e instanceof ProxyError)) throw e;
    console.info("[proxy] search fallback to MusicBrainz", e.status || "timeout");
  }
  return { kind: "mb", hits: await searchRecordings(q), fallback: true };
}

/** 제목이 같은 곡인지 (버전 표기·괄호 별칭 무시) */
function titleClose(a: string, b: string): boolean {
  const x = normalizeTitle(baseTitle(a));
  const y = normalizeTitle(baseTitle(b));
  return !!x && !!y && (x === y || x.includes(y) || y.includes(x));
}

export type ResolveResult = { id: string; via: "isrc" | "search" } | null;

/** 곡을 고른 뒤 MusicBrainz가 503이면 기다렸다 다시 (mbGet이 2·4초 재시도한 뒤 한 번 더 8초) */
export const RESOLVE_RETRY_MS = 8000;

export async function resolveWithRetry(t: SpotifyTrack): Promise<ResolveResult> {
  try {
    return await resolveSpotifyTrack(t);
  } catch (e) {
    if (!(e instanceof MbError && e.status === 503)) throw e;
    await new Promise((r) => setTimeout(r, RESOLVE_RETRY_MS));
    return resolveSpotifyTrack(t);
  }
}

/**
 * Spotify 곡 → MusicBrainz 녹음 ID.
 * ISRC 조회 → 없으면 "제목 가수" MusicBrainz 검색(제목이 맞는 첫 결과) → 그래도 없으면 null
 */
export async function resolveSpotifyTrack(t: SpotifyTrack): Promise<ResolveResult> {
  if (t.isrc) {
    const r = await findRecordingByIsrc(t.isrc);
    if (r) return { id: r.id, via: "isrc" };
  }
  const artist = t.artists[0]?.name ?? "";
  const hits = await searchRecordings(`${t.name} ${artist}`.trim());
  const hit = hits.find((h) => titleClose(h.title, t.name));
  return hit ? { id: hit.id, via: "search" } : null;
}
