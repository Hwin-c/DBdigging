/**
 * Genius API: 곡 찾기와 크레딧. 가사·설명 본문은 받아도 돌려주지 않는다 (비상업 이용, 가사 미사용).
 */
import { env, overlapArtist, overlapTitle, retryAfterOf, UpstreamError } from "./common.js";

async function genius<T>(path: string): Promise<T> {
  const key = env("GENIUS_ACCESS_TOKEN");
  if (!key) throw new UpstreamError("Genius 키 없음", 500, null);
  const res = await fetch(`https://api.genius.com${path}`, {
    headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
  });
  if (!res.ok) throw new UpstreamError("Genius", res.status, retryAfterOf(res));
  return (await res.json()) as T;
}

interface GArtist {
  id: number;
  name: string;
  url?: string;
  image_url?: string;
  alternate_names?: string[];
}
interface GHit {
  type: string;
  result: { id: number; title: string; url?: string; primary_artist?: GArtist; artist_names?: string };
}
interface GSong {
  id: number;
  url?: string;
  title: string;
  writer_artists?: GArtist[];
  producer_artists?: GArtist[];
  custom_performances?: Array<{ label: string; artists: GArtist[] }>;
}

/**
 * 크레딧 라벨 → 역할. 정확히 이 라벨만 쓴다
 * (Video *, Vocal Arranger, Executive Producer, 엔지니어, Publisher, Label 등은 제외)
 */
const LABEL_ROLE: Record<string, string> = {
  composer: "작곡",
  lyricist: "작사",
  arranger: "편곡",
  producer: "프로듀서",
  "co-producer": "프로듀서",
};

export interface CreditPerson {
  name: string;
  geniusId: number;
  url: string | null;
  roles: string[];
}

export type Credits =
  | { found: false }
  | { found: true; genius: { id: number; url: string | null; title: string; artist: string }; people: CreditPerson[] };

/** Genius 검색 → 제목·가수가 맞는 곡 (scripts/genius_probe.mjs와 같은 규칙) */
async function findSong(title: string, artist: string): Promise<GHit["result"] | null> {
  const s = await genius<{ response?: { hits?: GHit[] } }>(`/search?q=${encodeURIComponent(`${title} ${artist}`)}`);
  const hits = (s.response?.hits ?? []).filter((h) => h.type === "song").map((h) => h.result);
  return hits.find((h) => overlapTitle(h.title, title) && overlapArtist(h.primary_artist?.name ?? h.artist_names ?? "", artist)) ?? null;
}

export async function getCredits(candidates: Array<{ title: string; artist: string }>): Promise<Credits> {
  let hit: GHit["result"] | null = null;
  for (const c of candidates) {
    if (!c.title || !c.artist) continue;
    hit = await findSong(c.title, c.artist);
    if (hit) break;
  }
  if (!hit) return { found: false };

  const d = await genius<{ response?: { song?: GSong } }>(`/songs/${hit.id}?text_format=plain`);
  const song = d.response?.song;
  if (!song) return { found: false };

  const people = new Map<number, CreditPerson>();
  const add = (a: GArtist, role: string) => {
    const p = people.get(a.id) ?? { name: a.name, geniusId: a.id, url: a.url ?? null, roles: [] };
    if (!p.roles.includes(role)) p.roles.push(role);
    people.set(a.id, p);
  };
  let hasComposerOrLyricist = false;
  for (const cp of song.custom_performances ?? []) {
    const role = LABEL_ROLE[cp.label.trim().toLowerCase()];
    if (!role) continue;
    if (role === "작곡" || role === "작사") hasComposerOrLyricist = true;
    for (const a of cp.artists ?? []) add(a, role);
  }
  for (const a of song.producer_artists ?? []) add(a, "프로듀서");
  // Writer는 Composer·Lyricist 라벨이 하나도 없을 때만 '작사·작곡'으로 쓴다
  if (!hasComposerOrLyricist) for (const a of song.writer_artists ?? []) add(a, "작사·작곡");

  const ORDER = ["작곡", "작사", "작사·작곡", "편곡", "프로듀서"];
  for (const p of people.values()) p.roles.sort((x, y) => ORDER.indexOf(x) - ORDER.indexOf(y));
  return {
    found: true,
    // 가사·설명(description, lyrics 등) 필드는 넣지 않는다
    genius: { id: song.id, url: song.url ?? hit.url ?? null, title: song.title, artist: hit.primary_artist?.name ?? "" },
    people: [...people.values()],
  };
}

/**
 * Genius 기본 아바타 판별 (2026-12-02 실측 확인):
 * 사진이 없는 인물은 https://assets.genius.com/images/default_cover_image.png 또는 default_avatar* 를 돌려준다.
 */
export function isGeniusDefaultImage(url: string | null | undefined): boolean {
  if (!url) return true;
  return /assets\.genius\.com\/images\/default_|\/default_(?:avatar|cover_image|banner)/i.test(url);
}

export interface GeniusPersonInfo {
  image: string | null;
  geniusUrl: string | null;
}

/** Genius 인물 사진·주소 조회: geniusId가 있으면 /artists/{id}, 없으면 /search 결과의 primary_artist 중 이름 정확 일치만 */
export async function getGeniusPersonInfo(opts: {
  geniusId?: number | null;
  name?: string;
  exactMatch: (a: string, b: string) => boolean;
}): Promise<GeniusPersonInfo> {
  if (opts.geniusId && opts.geniusId > 0) {
    try {
      const d = await genius<{ response?: { artist?: GArtist } }>(`/artists/${opts.geniusId}?text_format=plain`);
      const art = d.response?.artist;
      if (art) {
        const img = art.image_url && !isGeniusDefaultImage(art.image_url) ? art.image_url : null;
        return { image: img, geniusUrl: art.url ?? null };
      }
    } catch (e) {
      if (e instanceof UpstreamError && e.status === 404) {
        /* 없는 ID면 이름 경로로 진행 */
      } else {
        throw e;
      }
    }
  }
  const q = (opts.name ?? "").trim();
  if (!q) return { image: null, geniusUrl: null };
  const s = await genius<{ response?: { hits?: GHit[] } }>(`/search?q=${encodeURIComponent(q)}`);
  for (const h of s.response?.hits ?? []) {
    const pa = h.result?.primary_artist;
    if (!pa?.name) continue;
    if (opts.exactMatch(pa.name, q)) {
      const img = pa.image_url && !isGeniusDefaultImage(pa.image_url) ? pa.image_url : null;
      return { image: img, geniusUrl: pa.url ?? null };
    }
  }
  return { image: null, geniusUrl: null };
}

export async function getGeniusPersonImage(opts: {
  geniusId?: number | null;
  name?: string;
  exactMatch: (a: string, b: string) => boolean;
}): Promise<string | null> {
  return (await getGeniusPersonInfo(opts)).image;
}
