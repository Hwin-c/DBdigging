/**
 * Spotify·Genius 중계 서버 (proxy/, Vercel). 키는 중계 서버에만 있고 이 주소는 공개 주소다.
 * - 실패(오류 응답·429·5초 시간 초과)하면 ProxyError를 던진다. 부르는 쪽은 기존 MusicBrainz 경로로 대체한다
 * - 크레딧 결과는 TwoLevelCache(메모리 + localStorage 7일)에 저장한다
 */
import { TwoLevelCache } from "./cache";
import { artistMatches, baseTitle } from "./filters";

export const PROXY_BASE = "https://dbdigging-proxy.vercel.app";
/** 이보다 늦으면 실패로 보고 대체 경로로 */
export const PROXY_TIMEOUT_MS = 5000;

/** 중계 서버 호출 수 (측정용, 캐시 적중은 세지 않음) */
export const proxyStats = { search: 0, credits: 0, person: 0, failed: 0 };

export class ProxyError extends Error {
  constructor(
    public status: number,
    public retryAfter: number | null = null,
  ) {
    super(`중계 서버 ${status}`);
    this.name = "ProxyError";
  }
}

async function proxyGet<T>(path: string, params: Record<string, string>): Promise<T> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), PROXY_TIMEOUT_MS);
  try {
    const res = await fetch(`${PROXY_BASE}${path}?${new URLSearchParams(params)}`, { signal: ctl.signal });
    if (!res.ok) {
      const ra = Number(res.headers.get("retry-after"));
      throw new ProxyError(res.status, Number.isFinite(ra) ? ra : null);
    }
    return (await res.json()) as T;
  } catch (e) {
    proxyStats.failed++;
    if (e instanceof ProxyError) throw e;
    throw new ProxyError(0); // 시간 초과·네트워크 오류
  } finally {
    clearTimeout(timer);
  }
}

/* ───────── 검색 (Spotify) ───────── */

/** proxy/api/search 응답의 곡 (proxy/lib/spotify.ts Track과 같음) */
export interface SpotifyTrack {
  id: string;
  name: string;
  /** nameEn: lang=ko 결과에서 같은 가수의 영문 표기 (예: 아이유 → IU). 중계 서버가 붙인다 */
  artists: Array<{ id: string; name: string; nameEn?: string }>;
  album: { name: string; release_date: string; image: string | null };
  isrc: string | null;
  duration_ms: number;
}

/** 한국어 제목(lang=ko), 질의에 든 가수와 맞는 곡을 앞으로(match=artist) */
export async function spotifySearch(q: string, limit = 10): Promise<SpotifyTrack[]> {
  proxyStats.search++;
  const j = await proxyGet<{ items?: SpotifyTrack[] }>("/api/search", { q, lang: "ko", match: "artist", limit: String(limit) });
  return j.items ?? [];
}

/** 가수 축 보충용 Spotify 검색: artist:"가수명" 한국어 결과, 최대 2페이지(20곡, ID 중복 제거) */
export async function spotifyArtistTracks(artistName: string, pages = 2): Promise<SpotifyTrack[]> {
  const clean = artistName.replace(/"/g, " ").trim();
  if (!clean) return [];
  const q = `artist:"${clean}"`;
  proxyStats.search++;
  const first = (await proxyGet<{ items?: SpotifyTrack[] }>("/api/search", { q, lang: "ko", limit: "10" })).items ?? [];
  const out = [...first];
  if (first.length >= 10 && pages >= 2) {
    try {
      proxyStats.search++;
      const next =
        (await proxyGet<{ items?: SpotifyTrack[] }>("/api/search", { q, lang: "ko", limit: "10", offset: "10" })).items ?? [];
      out.push(...next);
    } catch {
      /* 2페이지 실패 시 1페이지만 사용 */
    }
  }
  const seen = new Set<string>();
  return out.filter((t) => !seen.has(t.id) && seen.add(t.id));
}

export const spotifyTrackUrl = (id: string) => `https://open.spotify.com/track/${id}`;

const normTitleKey = (s: string) => baseTitle(s).toLowerCase().normalize("NFKC").replace(/[\s\p{P}\p{S}]+/gu, "");

/** Spotify 제목·가수 검색 결과 중 가수(정규화·별칭·한영)와 제목이 모두 맞는 곡만 고른다 */
export function pickSpotifyWidgetTrack(
  items: SpotifyTrack[],
  want: { title: string; artist: string; artistAliases?: string[] },
): SpotifyTrack | null {
  const wantTitle = normTitleKey(want.title);
  for (const t of items) {
    const artistOk = t.artists.some(
      (a) =>
        artistMatches(a.name, want.artist, want.artistAliases) ||
        (!!a.nameEn && artistMatches(a.nameEn, want.artist, want.artistAliases)),
    );
    if (!artistOk) continue;
    const gotTitle = normTitleKey(t.name);
    if (!wantTitle || !gotTitle || gotTitle === wantTitle || gotTitle.includes(wantTitle) || wantTitle.includes(gotTitle)) {
      return t;
    }
  }
  return null;
}

/**
 * Spotify 위젯용 곡 ID: ISRC가 있으면 isrc:검색 1건, 없으면 "제목 가수" 검색 결과 중 가수·제목이 모두 일치할 때만.
 * "Spotify로 듣기"를 누를 때만 부른다
 */
export async function spotifyTrackFor(c: {
  isrc?: string;
  title: string;
  artist: string;
  artistAliases?: string[];
}): Promise<string | null> {
  if (c.isrc) {
    proxyStats.search++;
    const j = await proxyGet<{ items?: SpotifyTrack[] }>("/api/search", { q: `isrc:${c.isrc}`, limit: "1" });
    if (j.items?.[0]) return j.items[0].id;
  }
  proxyStats.search++;
  const j = await proxyGet<{ items?: SpotifyTrack[] }>("/api/search", { q: `${c.title} ${c.artist}`, lang: "ko", limit: "5" });
  const hit = pickSpotifyWidgetTrack(j.items ?? [], c);
  return hit ? hit.id : null;
}

/* ───────── 크레딧 (Genius) ───────── */

export interface GeniusPerson {
  name: string;
  geniusId: number;
  url: string | null;
  /** 작곡·작사·작사·작곡·편곡·프로듀서 */
  roles: string[];
}

export type GeniusCredits =
  | { found: false }
  | { found: true; genius: { id: number; url: string | null; title: string; artist: string }; people: GeniusPerson[] };

const creditCache = new TwoLevelCache("gn:");
const creditInflight = new Map<string, Promise<GeniusCredits>>();

/** Genius 크레딧. 결과(없음 포함)는 캐시에 저장하고, 중계 서버 실패는 저장하지 않고 던진다 */
export function geniusCredits(c: { title: string; artist: string; isrc?: string }): Promise<GeniusCredits> {
  const key = `${c.isrc ?? ""}|${c.title}|${c.artist}`;
  const hit = creditCache.get<GeniusCredits>(key);
  if (hit) return Promise.resolve(hit);
  let p = creditInflight.get(key);
  if (!p) {
    proxyStats.credits++;
    p = proxyGet<GeniusCredits>("/api/credits", {
      title: c.title,
      artist: c.artist,
      ...(c.isrc ? { isrc: c.isrc } : {}),
    })
      .then((r) => {
        creditCache.set(key, r);
        return r;
      })
      .finally(() => creditInflight.delete(key));
    creditInflight.set(key, p);
  }
  return p;
}

/* ───────── 인물 사진 (Genius → Spotify) ───────── */

export interface PersonImageResult {
  image: string | null;
  source: "genius" | "spotify" | null;
  spotifyId?: string | null;
  spotifyUrl?: string | null;
  geniusUrl?: string | null;
}

const personImgCache = new TwoLevelCache("pi2:"); // 기본 TTL 7일 (spotifyUrl·geniusUrl 포함)
const personImgInflight = new Map<string, Promise<PersonImageResult>>();

/** 인물 사진 조회 (/api/person). 성공 결과(없음 포함)는 7일 캐시, 중계 서버 오류는 저장하지 않는다 */
export function fetchPersonImage(opts: { name: string; geniusId?: number | null }): Promise<PersonImageResult> {
  const name = opts.name.trim();
  const gid = opts.geniusId && opts.geniusId > 0 ? String(opts.geniusId) : "";
  const key = `${gid}|${name.toLowerCase()}`;
  const hit = personImgCache.get<PersonImageResult>(key);
  if (hit !== undefined) return Promise.resolve(hit);
  let p = personImgInflight.get(key);
  if (!p) {
    proxyStats.person++;
    p = proxyGet<PersonImageResult>("/api/person", {
      ...(name ? { name } : {}),
      ...(gid ? { geniusId: gid } : {}),
    })
      .then((r) => {
        personImgCache.set(key, r);
        return r;
      })
      .finally(() => personImgInflight.delete(key));
    personImgInflight.set(key, p);
  }
  return p;
}

/* ───────── 요즘 많이 듣는 곡 (Apple Music 한국 RSS) ───────── */

export interface PopularSong {
  id: string;
  title: string;
  artist: string;
  cover: string | null;
  appleUrl: string | null;
}

export interface PopularResponse {
  title: string;
  updated: string;
  items: PopularSong[];
}

let popularMem: { data: PopularResponse; at: number } | null = null;
const POPULAR_TTL_MS = 6 * 60 * 60 * 1000;

/** 중계 서버 /api/popular 조회 (메모리 6시간 캐시, 실패 시 ProxyError) */
export async function fetchPopularSongs(): Promise<PopularResponse> {
  if (popularMem && Date.now() - popularMem.at < POPULAR_TTL_MS) return popularMem.data;
  const data = await proxyGet<PopularResponse>("/api/popular", {});
  popularMem = { data, at: Date.now() };
  return data;
}
