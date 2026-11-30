/**
 * 시작 화면 검색.
 * 1) 중계 서버의 Spotify 검색 (lang=ko, match=artist). 가수가 질의와 맞는 결과는 위에, 나머지는 '다른 결과'
 * 2) 중계 서버가 실패(오류·429·5초 시간 초과)하거나 결과가 없으면 기존 MusicBrainz 검색
 * 곡을 고르면 ISRC로 MusicBrainz 녹음을 찾고(여러 개면 대표 녹음 규칙), 없으면 제목·가수 검색으로 찾는다.
 */
import { baseTitle } from "./filters";
import { findRecordingByIsrc, normalizeTitle, searchRecordings, type SearchHit } from "./mb/api";
import { MbError } from "./mb/client";
import { ProxyError, spotifySearch, type SpotifyTrack } from "./proxy";

export type StartSearchResult =
  | { kind: "spotify"; matched: SpotifyTrack[]; others: SpotifyTrack[] }
  | { kind: "mb"; hits: SearchHit[]; fallback: boolean };

const norm = (s: string) => s.toLowerCase().normalize("NFKC").replace(/[\s\p{P}\p{S}]+/gu, "");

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

export async function startSearch(q: string): Promise<StartSearchResult> {
  try {
    const items = await spotifySearch(q);
    if (items.length) {
      // 질의에 가수가 있으면 그 가수의 곡을 위에. 없으면 제목이 질의와 같은 곡을 위에 ("love is lonely" → NMIXX 곡만)
      let matched = items.filter((t) => artistInQuery(t, q));
      // 가수가 맞는 곡 안에서는 제목이 질의에 들어 있는 곡을 먼저 ("싫은 날 아이유" → 싫은 날이 밤편지보다 위)
      const nq = norm(q);
      const inQuery = (t: SpotifyTrack) => {
        const nt = normalizeTitle(baseTitle(t.name));
        return !!nt && nq.includes(nt);
      };
      matched = [...matched.filter(inQuery), ...matched.filter((t) => !inQuery(t))];
      if (!matched.length) matched = items.filter((t) => titleIsQuery(t, q));
      return matched.length
        ? { kind: "spotify", matched, others: items.filter((t) => !matched.includes(t)) }
        : { kind: "spotify", matched: items, others: [] };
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
