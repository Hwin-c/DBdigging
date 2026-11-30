/**
 * GET /api/credits?title=...&artist=...[&isrc=...]
 * Genius에서 제목·가수가 맞는 곡을 찾아 크레딧만 돌려준다 (가사·설명 본문은 절대 넣지 않음).
 * isrc를 주면 Spotify에서 같은 곡의 제목·가수(영문 표기가 많음)를 얻어 두 번째 후보로 쓴다.
 * 반환: {found:true, genius:{id,url,title,artist}, people:[{name, geniusId, url, roles[]}]} 또는 {found:false}
 * 상대 import는 .js 확장자를 붙인다 (Vercel에서 ESM으로 실행될 때 확장자 없는 경로를 찾지 못함)
 */
import { handler, json } from "../lib/common.js";
import { getCredits } from "../lib/genius.js";
import { searchTracks } from "../lib/spotify.js";

const MAX_LEN = 200;

export const GET = handler(async (req, origin) => {
  const url = new URL(req.url);
  const title = (url.searchParams.get("title") ?? "").trim();
  const artist = (url.searchParams.get("artist") ?? "").trim();
  const isrc = (url.searchParams.get("isrc") ?? "").trim().toUpperCase();
  if ((!title || !artist) && !isrc)
    return json({ error: "title과 artist, 또는 isrc가 필요합니다", status: 400, retryAfter: null }, 400, origin);
  if (title.length > MAX_LEN || artist.length > MAX_LEN || (isrc && !/^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(isrc)))
    return json({ error: "잘못된 값", status: 400, retryAfter: null }, 400, origin);
  const candidates = [{ title, artist }];
  if (isrc) {
    const sp = await searchTracks(`isrc:${isrc}`, 1);
    if (sp[0]) candidates.push({ title: sp[0].name, artist: sp[0].artists[0]?.name ?? "" });
  }
  return json(await getCredits(candidates), 200, origin);
});

/** 사전 요청은 공통 입구(gate)에서 204로 끝난다 */
export const OPTIONS = handler(async () => new Response(null, { status: 204 }));
