/**
 * GET /api/popular
 * Apple Music 한국 인기곡 RSS → 곡명·가수·표지·Apple 링크 (캐시 6시간).
 * RSS 응답이 504면 최대 3회 재시도한다.
 * 상대 import는 .js 확장자를 붙인다 (Vercel ESM).
 */
import { handler, json, UpstreamError } from "../lib/common.js";

const APPLE_KR_RSS = "https://rss.marketingtools.apple.com/api/v2/kr/music/most-played/10/songs.json";
const CACHE_6H = "public, max-age=21600, s-maxage=21600, stale-while-revalidate=21600";
const MAX_504_RETRIES = 3;

interface AppleRssSong {
  id?: string;
  name?: string;
  artistName?: string;
  artworkUrl100?: string;
  url?: string;
}

interface AppleRssResponse {
  feed?: {
    title?: string;
    updated?: string;
    results?: AppleRssSong[];
  };
}

export interface PopularSongItem {
  id: string;
  title: string;
  artist: string;
  cover: string | null;
  appleUrl: string | null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function artwork600(url?: string): string | null {
  if (!url) return null;
  return url.replace(/\/\d+x\d+bb\.(jpg|png)$/, "/600x600bb.$1");
}

async function fetchAppleRssWithRetry(): Promise<AppleRssResponse> {
  let lastStatus = 504;
  for (let attempt = 0; attempt <= MAX_504_RETRIES; attempt++) {
    const res = await fetch(APPLE_KR_RSS, { headers: { Accept: "application/json" } });
    if (res.ok) return (await res.json()) as AppleRssResponse;
    lastStatus = res.status;
    if (res.status === 504 && attempt < MAX_504_RETRIES) {
      await sleep(400 * (attempt + 1));
      continue;
    }
    throw new UpstreamError("Apple Music RSS", res.status, null);
  }
  throw new UpstreamError("Apple Music RSS", lastStatus, null);
}

export const GET = handler(async (_req, origin) => {
  const data = await fetchAppleRssWithRetry();
  const feed = data.feed;
  const items: PopularSongItem[] = (feed?.results ?? [])
    .filter((r) => r.name && r.artistName)
    .map((r, i) => ({
      id: r.id || `apple-${i}`,
      title: r.name!,
      artist: r.artistName!,
      cover: artwork600(r.artworkUrl100),
      appleUrl: r.url ?? null,
    }));

  return json(
    {
      title: "요즘 많이 듣는 곡",
      updated: feed?.updated ?? new Date().toISOString(),
      items,
    },
    200,
    origin,
    { "Cache-Control": CACHE_6H },
  );
});

export const OPTIONS = handler(async () => new Response(null, { status: 204 }));
