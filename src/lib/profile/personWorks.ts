import { filterSingerSpotifyTracks } from "../deck";
import { isBackingTrack } from "../filters";
import { linkedNow, linkGeniusPerson } from "../geniusLink";
import { getIdxPerson, getIdxWork, IDX_ROLES, type IdxWork } from "../idx";
import { normalizeTitle } from "../mb/api";
import { spotifyArtistTracks, type SpotifyTrack } from "../proxy";
import { isMakerRole } from "./aggregate";

export interface OtherSongItem {
  kind: "mb" | "spotify";
  /** MusicBrainz 녹음 ID 또는 "sp:{spotifyId}" */
  id: string;
  title: string;
  artist: string;
  cover?: string | null;
  isrc?: string | null;
  year?: string;
  alreadyKept: boolean;
  spTrack?: SpotifyTrack;
}

export interface KeptSongLookup {
  ids: Set<string>;
  isrcs: Set<string>;
  titleKeys: Set<string>;
}

const normPair = (title: string, artist: string) =>
  `${normalizeTitle(title)}|${artist.toLowerCase().normalize("NFKC").replace(/[\s\p{P}\p{S}]+/gu, "")}`;

export function buildKeptSongLookup(
  keptSongs: Array<{ id: string; title: string; artist: string; isrc?: string | null }>,
): KeptSongLookup {
  const ids = new Set<string>();
  const isrcs = new Set<string>();
  const titleKeys = new Set<string>();
  for (const s of keptSongs) {
    ids.add(s.id);
    if (s.isrc) isrcs.add(s.isrc.toUpperCase());
    const tk = normPair(s.title, s.artist);
    if (tk !== "|") titleKeys.add(tk);
  }
  return { ids, isrcs, titleKeys };
}

export function isSongAlreadyKept(
  candidate: { id: string; title: string; artist: string; isrc?: string | null },
  kept: KeptSongLookup,
): boolean {
  if (kept.ids.has(candidate.id)) return true;
  if (candidate.isrc && kept.isrcs.has(candidate.isrc.toUpperCase())) return true;
  const tk = normPair(candidate.title, candidate.artist);
  return tk !== "|" && kept.titleKeys.has(tk);
}

/** 색인 작품 목록에서 만든 사람의 대표 녹음 후보(최대 limit곡)를 추린다 (반주·중복 제외, 이미 담은 곡 표시) */
export function selectMakerWorksFromIndex(
  works: Array<{ wid: string; code: string; work: IdxWork | null }>,
  kept: KeptSongLookup,
  limit = 20,
): OtherSongItem[] {
  const seenTitle = new Set<string>();
  const seenRec = new Set<string>();
  const out: OtherSongItem[] = [];

  for (const { code, work } of works) {
    if (!IDX_ROLES[code] || !work?.r?.id) continue;
    const rep = work.r;
    const title = rep.t || work.t;
    if (!title || isBackingTrack(title)) continue;
    if (seenRec.has(rep.id)) continue;
    const tKey = normPair(title, rep.a);
    if (seenTitle.has(tKey)) continue;
    seenRec.add(rep.id);
    seenTitle.add(tKey);

    out.push({
      kind: "mb",
      id: rep.id,
      title,
      artist: rep.a,
      isrc: rep.i ?? null,
      year: rep.y ? String(rep.y) : undefined,
      alreadyKept: isSongAlreadyKept({ id: rep.id, title, artist: rep.a, isrc: rep.i }, kept),
    });
    if (out.length >= limit) break;
  }
  return out;
}

/** Spotify 검색 결과에서 가수의 다른 곡 후보(최대 limit곡)를 추린다 (가수 ID 일치·버전·반주 필터 + 이미 담은 곡 표시) */
export function selectSingerTracksFromSpotify(
  rawTracks: SpotifyTrack[],
  singerName: string,
  kept: KeptSongLookup,
  opts: { spotifyArtistId?: string | null; limit?: number } = {},
): OtherSongItem[] {
  const limit = opts.limit ?? 20;
  const { tracks } = filterSingerSpotifyTracks(rawTracks, singerName, {
    spotifyArtistId: opts.spotifyArtistId ?? undefined,
  });
  return tracks.slice(0, limit).map((t) => {
    const artist = t.artists.map((a) => a.name).join(", ");
    const id = `sp:${t.id}`;
    return {
      kind: "spotify",
      id,
      title: t.name,
      artist,
      cover: t.album.image,
      isrc: t.isrc,
      year: t.album.release_date ? t.album.release_date.slice(0, 4) : undefined,
      alreadyKept: isSongAlreadyKept({ id, title: t.name, artist, isrc: t.isrc }, kept),
      spTrack: t,
    };
  });
}

/** 패널용 "다른 곡" 비동기 로더 (만든 사람 → 정적 색인 p/ 대표 녹음 최대 20곡, 가수 → Spotify 검색 최대 20곡) */
export async function loadPersonOtherSongs(
  person: {
    id: string;
    name: string;
    roles: string[];
    spotifyId?: string | null;
  },
  kept: KeptSongLookup,
  preferMode?: "maker" | "singer",
): Promise<{ mode: "maker" | "singer"; items: OtherSongItem[] }> {
  const rawId = person.id.startsWith("p:") ? person.id.slice(2) : person.id;
  const hasMaker = person.roles.some(isMakerRole);
  const hasSinger = person.roles.includes("가수");
  const tryMaker = preferMode === "singer" && hasSinger ? false : hasMaker;

  if (tryMaker) {
    let mbid: string | null = /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(rawId) ? rawId : null;
    if (!mbid && rawId.startsWith("gn:")) {
      const gnName = rawId.slice(3) || person.name;
      const linked = linkedNow(gnName) ?? (await linkGeniusPerson(gnName, { low: true }).catch(() => null));
      if (linked) mbid = linked.personId;
    }
    if (mbid) {
      const idxP = await getIdxPerson(mbid);
      const coreEntries = (idxP?.w ?? []).filter(([, code]) => !!IDX_ROLES[code]).slice(0, 32);
      if (coreEntries.length > 0) {
        const works = await Promise.all(
          coreEntries.map(async ([wid, code]) => ({
            wid,
            code,
            work: await getIdxWork(wid),
          })),
        );
        const items = selectMakerWorksFromIndex(works, kept, 20);
        if (items.length > 0 || !hasSinger) {
          return { mode: "maker", items };
        }
      }
    }
    if (!hasSinger) {
      return { mode: "maker", items: [] };
    }
  }

  // 가수 경로: /api/search?q=artist:"이름"&lang=ko (최대 2페이지)
  const spIdFromPerson = rawId.startsWith("sp-artist:") ? rawId.slice("sp-artist:".length) : person.spotifyId;
  const rawTracks = await spotifyArtistTracks(person.name, 2);
  const items = selectSingerTracksFromSpotify(rawTracks, person.name, kept, {
    spotifyArtistId: spIdFromPerson,
    limit: 20,
  });
  return { mode: "singer", items };
}
