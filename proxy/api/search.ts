/**
 * GET /api/search?q=...&limit=10[&match=artist][&lang=ko]
 * Spotify 곡 검색 (type=track, market=KR). 미리듣기 여부는 돌려주지 않는다.
 * - match=artist: 질의에 들어 있는 가수 이름과 결과 가수가 맞는 곡을 앞으로 (나머지는 순서 유지한 채 뒤로)
 * - lang(또는 요청의 Accept-Language)을 Spotify에 넘긴다. 예: lang=ko
 * 상대 import는 .js 확장자를 붙인다 (Vercel에서 ESM으로 실행될 때 확장자 없는 경로를 찾지 못함)
 */
import { handler, json, norm } from "../lib/common.js";
import { searchTracks, type Track } from "../lib/spotify.js";

const MAX_Q = 200;

/** 질의에 결과 가수 이름이 들어 있는지 ("Supernova aespa" ↔ aespa) */
function artistInQuery(t: Track, q: string): boolean {
  const nq = norm(q);
  return t.artists.some((a) => {
    const na = norm(a.name);
    return na.length >= 2 && nq.includes(na);
  });
}

export const GET = handler(async (req, origin) => {
  const url = new URL(req.url);
  const q = (url.searchParams.get("q") ?? "").trim();
  if (!q || q.length > MAX_Q) return json({ error: "q가 필요합니다 (200자 이하)", status: 400, retryAfter: null }, 400, origin);
  const limit = Math.min(10, Math.max(1, Number(url.searchParams.get("limit") ?? "10") || 10));
  const lang = url.searchParams.get("lang") ?? req.headers.get("accept-language") ?? undefined;
  let items = await searchTracks(q, limit, lang || undefined);
  if (url.searchParams.get("match") === "artist") {
    const hit = items.filter((t) => artistInQuery(t, q));
    items = [...hit, ...items.filter((t) => !hit.includes(t))];
  }
  return json({ q, items }, 200, origin);
});

/** 사전 요청은 공통 입구(gate)에서 204로 끝난다 */
export const OPTIONS = handler(async () => new Response(null, { status: 204 }));
