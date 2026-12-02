/** Spotify Web API (Client Credentials). 토큰은 함수 메모리에 만료 전까지 재사용 */
import { env, retryAfterOf, UpstreamError } from "./common.js";

let token: { value: string; expires: number } | null = null;

async function getToken(): Promise<string> {
  if (token && Date.now() < token.expires - 60_000) return token.value;
  const id = env("SPOTIFY_CLIENT_ID");
  const secret = env("SPOTIFY_CLIENT_SECRET");
  if (!id || !secret) throw new UpstreamError("Spotify 키 없음", 500, null);
  const res = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: { Authorization: `Basic ${btoa(`${id}:${secret}`)}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: "grant_type=client_credentials",
  });
  if (!res.ok) throw new UpstreamError("Spotify 토큰", res.status, retryAfterOf(res));
  const j = (await res.json()) as { access_token: string; expires_in: number };
  token = { value: j.access_token, expires: Date.now() + j.expires_in * 1000 };
  return token.value;
}

/** Spotify 검색 응답 중 쓰는 필드 (2026-11-30 probe로 확인) */
interface SpTrack {
  id: string;
  name: string;
  duration_ms: number;
  artists: Array<{ id: string; name: string }>;
  album?: { name?: string; release_date?: string; images?: Array<{ url: string; width?: number }> };
  external_ids?: { isrc?: string };
}

export interface Track {
  id: string;
  name: string;
  /** nameEn: lang을 주고 검색했을 때 같은 가수의 언어 없는 표기 (예: 아이유 → IU). 같으면 생략 */
  artists: Array<{ id: string; name: string; nameEn?: string }>;
  album: { name: string; release_date: string; image: string | null };
  isrc: string | null;
  duration_ms: number;
}

function toTrack(t: SpTrack): Track {
  const imgs = [...(t.album?.images ?? [])].sort((a, b) => (b.width ?? 0) - (a.width ?? 0));
  // 너무 큰 표지 대신 300px 근처
  const img = imgs.find((i) => (i.width ?? 0) <= 320) ?? imgs[imgs.length - 1] ?? imgs[0];
  return {
    id: t.id,
    name: t.name,
    artists: t.artists.map((a) => ({ id: a.id, name: a.name })),
    album: { name: t.album?.name ?? "", release_date: t.album?.release_date ?? "", image: img?.url ?? null },
    isrc: t.external_ids?.isrc ?? null,
    duration_ms: t.duration_ms,
  };
}

/** type=track, market=KR. lang을 주면 Accept-Language로 넘긴다 (예: "ko") */
export async function searchTracks(q: string, limit: number, lang?: string, offset = 0): Promise<Track[]> {
  const t = await getToken();
  const sp = new URLSearchParams({
    q,
    type: "track",
    market: "KR",
    limit: String(limit),
    ...(offset > 0 ? { offset: String(offset) } : {}),
  });
  const res = await fetch(`https://api.spotify.com/v1/search?${sp}`, {
    headers: { Authorization: `Bearer ${t}`, ...(lang ? { "Accept-Language": lang } : {}) },
  });
  if (res.status === 401) token = null; // 만료·폐기된 토큰은 다음 요청에서 다시 받는다
  if (!res.ok) throw new UpstreamError("Spotify", res.status, retryAfterOf(res));
  const j = (await res.json()) as { tracks?: { items?: SpTrack[] } };
  return (j.tracks?.items ?? []).map(toTrack);
}

interface SpArtistItem {
  id: string;
  name: string;
  external_urls?: { spotify?: string };
  images?: Array<{ url: string; width?: number; height?: number }>;
}

export interface SpotifyArtistInfo {
  image: string | null;
  spotifyId: string | null;
  spotifyUrl: string | null;
}

function pickArtistImage(images: SpArtistItem["images"]): string | null {
  const imgs = [...(images ?? [])].sort((a, b) => (b.width ?? 0) - (a.width ?? 0));
  if (!imgs.length) return null;
  const mid = imgs.find((i) => (i.width ?? 0) <= 360 && (i.width ?? 0) >= 160) ?? imgs[0];
  return mid?.url ?? null;
}

async function searchArtistsRaw(q: string, limit: number, lang?: string): Promise<SpArtistItem[]> {
  const t = await getToken();
  const sp = new URLSearchParams({ q, type: "artist", market: "KR", limit: String(limit) });
  const res = await fetch(`https://api.spotify.com/v1/search?${sp}`, {
    headers: { Authorization: `Bearer ${t}`, ...(lang ? { "Accept-Language": lang } : {}) },
  });
  if (res.status === 401) token = null;
  if (!res.ok) throw new UpstreamError("Spotify", res.status, retryAfterOf(res));
  const j = (await res.json()) as { artists?: { items?: SpArtistItem[] } };
  return j.artists?.items ?? [];
}

/** Spotify type=artist 검색: 이름(한국어·영어 표기)이 정확히 일치하는 아티스트의 이미지·ID·프로필 주소를 돌려준다 */
export async function findSpotifyArtistInfo(
  name: string,
  exactMatch: (a: string, b: string) => boolean,
): Promise<SpotifyArtistInfo> {
  const q = name.trim();
  if (!q) return { image: null, spotifyId: null, spotifyUrl: null };
  const [koItems, enItems] = await Promise.all([
    searchArtistsRaw(q, 5, "ko"),
    searchArtistsRaw(q, 5).catch(() => [] as SpArtistItem[]),
  ]);
  const enById = new Map(enItems.map((a) => [a.id, a]));
  for (const a of [...koItems, ...enItems]) {
    const enName = enById.get(a.id)?.name;
    if (exactMatch(a.name, q) || (enName && exactMatch(enName, q))) {
      return {
        image: pickArtistImage(a.images),
        spotifyId: a.id,
        spotifyUrl: a.external_urls?.spotify ?? `https://open.spotify.com/artist/${a.id}`,
      };
    }
  }
  return { image: null, spotifyId: null, spotifyUrl: null };
}

export async function findSpotifyArtistImage(
  name: string,
  exactMatch: (a: string, b: string) => boolean,
): Promise<string | null> {
  return (await findSpotifyArtistInfo(name, exactMatch)).image;
}
