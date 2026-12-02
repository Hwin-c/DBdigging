/**
 * GET /api/person?name=...&geniusId=...
 * 인물 사진 및 외부 프로필 주소 조회 (응답 캐시 7일).
 * 1) Genius 인물(geniusId가 있으면 /artists/{id}, 없으면 /search 정확 일치)의 image_url(기본 아바타 제외) · geniusUrl
 * 2) Spotify type=artist 검색(이름이 정확히 일치할 때만)의 이미지 · spotifyId · spotifyUrl
 * 반환: { image, source: "genius" | "spotify" | null, spotifyId, spotifyUrl, geniusUrl }
 * 상대 import는 .js 확장자를 붙인다 (Vercel ESM)
 */
import { handler, json, titleKeys } from "../lib/common.js";
import { getGeniusPersonInfo } from "../lib/genius.js";
import { findSpotifyArtistInfo } from "../lib/spotify.js";

const MAX_LEN = 120;
const CACHE_7D = "public, max-age=604800, s-maxage=604800, stale-while-revalidate=604800";

/** "IU (아이유)" ↔ "아이유" / "IU", "KENZIE (KOR)" ↔ "KENZIE" 처럼 대표·괄호 별칭이 정확히 같은 이름인지 */
export function exactPersonName(candidate: string, query: string): boolean {
  const cleanDisamb = (s: string) => s.replace(/\s*\((?:KOR|Singer|Producer|Composer|Rapper|KR|JP|US)\)\s*$/i, "").trim();
  const ka = titleKeys(cleanDisamb(candidate));
  const kb = titleKeys(cleanDisamb(query));
  if (!ka.size || !kb.size) return false;
  return [...ka].some((x) => kb.has(x));
}

export const GET = handler(async (req, origin) => {
  const url = new URL(req.url);
  const name = (url.searchParams.get("name") ?? "").trim();
  const rawId = (url.searchParams.get("geniusId") ?? "").trim();
  const geniusId = rawId ? Number(rawId) : null;

  if (!name && (!geniusId || !Number.isInteger(geniusId) || geniusId <= 0)) {
    return json({ error: "name 또는 geniusId가 필요합니다", status: 400, retryAfter: null }, 400, origin);
  }
  if (name.length > MAX_LEN || (rawId && (!Number.isInteger(geniusId) || (geniusId ?? 0) <= 0))) {
    return json({ error: "잘못된 값", status: 400, retryAfter: null }, 400, origin);
  }

  const [gRes, spRes] = await Promise.allSettled([
    getGeniusPersonInfo({ geniusId, name, exactMatch: exactPersonName }),
    name
      ? findSpotifyArtistInfo(name, exactPersonName)
      : Promise.resolve({ image: null, spotifyId: null, spotifyUrl: null }),
  ]);

  const gErr = gRes.status === "rejected" ? gRes.reason : null;
  const spErr = spRes.status === "rejected" ? spRes.reason : null;

  // 두 외부 API가 모두 오류(키 누락·429·5xx)로 실패했으면 빈 결과를 7일 캐시하지 않고 오류로 응답
  if (gErr && (!name || spErr)) throw (spErr ?? gErr);

  const gInfo = gRes.status === "fulfilled" ? gRes.value : { image: null, geniusUrl: null };
  const spInfo = spRes.status === "fulfilled" ? spRes.value : { image: null, spotifyId: null, spotifyUrl: null };

  const image = gInfo.image ?? spInfo.image ?? null;
  const source: "genius" | "spotify" | null = gInfo.image ? "genius" : spInfo.image ? "spotify" : null;

  return json(
    {
      image,
      source,
      spotifyId: spInfo.spotifyId,
      spotifyUrl: spInfo.spotifyUrl,
      geniusUrl: gInfo.geniusUrl,
    },
    200,
    origin,
    { "Cache-Control": CACHE_7D },
  );
});

export const OPTIONS = handler(async () => new Response(null, { status: 204 }));
