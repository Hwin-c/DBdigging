/**
 * GET /api/search?q=...&limit=10[&offset=0][&match=artist][&lang=ko]
 * Spotify 곡 검색 (type=track, market=KR). 미리듣기 여부는 돌려주지 않는다.
 * - match=artist: 질의에 들어 있는 가수 이름과 결과 가수가 맞는 곡을 앞으로 (나머지는 순서 유지한 채 뒤로)
 * - lang(또는 요청의 Accept-Language)을 Spotify에 넘긴다. 예: lang=ko. 이때 가수마다 영문 표기 nameEn을 붙인다
 * 상대 import는 .js 확장자를 붙인다 (Vercel에서 ESM으로 실행될 때 확장자 없는 경로를 찾지 못함)
 */
import { handler, json, norm } from "../lib/common.js";
import { searchTracks, type Track } from "../lib/spotify.js";

const MAX_Q = 200;

/** 질의에 결과 가수 이름(한글·영문 표기 둘 다)이 들어 있는지 ("밤편지 IU" ↔ 아이유/IU) */
function artistInQuery(t: Track, q: string): boolean {
  const nq = norm(q);
  return t.artists.some((a) =>
    [a.name, a.nameEn].some((n) => {
      const na = norm(n);
      return na.length >= 2 && nq.includes(na);
    }),
  );
}

/**
 * lang으로 받은 결과에 영문 가수명(nameEn)을 붙인다: 같은 질의를 언어 없이 한 번 더 검색해 가수 ID로 맞춘다.
 * (가수 ID는 언어와 무관하게 같다. 두 번째 검색이 실패하면 nameEn 없이 그대로)
 */
async function addEnglishNames(items: Track[], q: string, limit: number, offset = 0): Promise<Track[]> {
  let en: Track[] = [];
  try {
    en = await searchTracks(q, limit, undefined, offset);
  } catch {
    return items;
  }
  const names = new Map<string, string>();
  for (const t of en) for (const a of t.artists) names.set(a.id, a.name);
  return items.map((t) => ({
    ...t,
    artists: t.artists.map((a) => {
      const n = names.get(a.id);
      return n && n !== a.name ? { ...a, nameEn: n } : a;
    }),
  }));
}

export const GET = handler(async (req, origin) => {
  const url = new URL(req.url);
  const q = (url.searchParams.get("q") ?? "").trim();
  if (!q || q.length > MAX_Q) return json({ error: "q가 필요합니다 (200자 이하)", status: 400, retryAfter: null }, 400, origin);
  const limit = Math.min(10, Math.max(1, Number(url.searchParams.get("limit") ?? "10") || 10));
  const offset = Math.min(100, Math.max(0, Math.floor(Number(url.searchParams.get("offset") ?? "0") || 0)));
  const lang = url.searchParams.get("lang") ?? req.headers.get("accept-language") ?? undefined;
  let items = await searchTracks(q, limit, lang || undefined, offset);
  if (lang) items = await addEnglishNames(items, q, limit, offset);
  if (url.searchParams.get("match") === "artist") {
    const hit = items.filter((t) => artistInQuery(t, q));
    items = [...hit, ...items.filter((t) => !hit.includes(t))];
  }
  return json({ q, items }, 200, origin);
});

/** 사전 요청은 공통 입구(gate)에서 204로 끝난다 */
export const OPTIONS = handler(async () => new Response(null, { status: 204 }));
