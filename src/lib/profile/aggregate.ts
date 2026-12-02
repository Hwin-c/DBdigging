import type { PathStep } from "../deck";
import type {
  ProfileMaker,
  ProfilePersonDoc,
  ProfileSessionDoc,
  ProfileSinger,
  ProfileSongDoc,
  ProfileSongInput,
  ProfileState,
} from "./types";

const MAKER_ROLES = new Set(["작곡", "작사", "작사·작곡", "편곡", "프로듀서"]);

export function isMakerRole(role: string): boolean {
  return MAKER_ROLES.has(role);
}

/** Firestore 문서 ID에 `/`가 들어가지 않도록 정리 */
export function safeDocId(raw: string): string {
  return raw.trim().replace(/\//g, "⁄") || "unknown";
}

export function makeMergeId(): string {
  const rnd = Math.random().toString(36).slice(2, 10);
  return `m_${Date.now().toString(36)}_${rnd}`;
}

export function emptyProfileState(mergeId = makeMergeId(), now = Date.now()): ProfileState {
  return {
    mergeId,
    createdAt: now,
    lastSeenAt: now,
    totals: { songsSeen: 0, kept: 0, playMs: 0, sessions: 0 },
    songs: {},
    people: {},
    sessions: {},
    mergedIds: [],
  };
}

function mergeMakers(a: ProfileMaker[], b: ProfileMaker[]): ProfileMaker[] {
  const map = new Map<string, ProfileMaker>();
  for (const m of [...a, ...b]) {
    const id = safeDocId(m.id);
    if (!id || !m.name.trim()) continue;
    const cur = map.get(id);
    if (cur) {
      const roles = [...new Set([...cur.roles, ...m.roles])];
      map.set(id, { id, name: cur.name || m.name, roles });
    } else {
      map.set(id, { id, name: m.name.trim(), roles: [...new Set(m.roles)] });
    }
  }
  return [...map.values()];
}

function mergeSingers(a: ProfileSinger[], b: ProfileSinger[]): ProfileSinger[] {
  const map = new Map<string, ProfileSinger>();
  for (const s of [...a, ...b]) {
    const id = safeDocId(s.id);
    if (!id || !s.name.trim()) continue;
    if (!map.has(id)) map.set(id, { id, name: s.name.trim() });
  }
  return [...map.values()];
}

/**
 * 곡·세션 목록으로부터 사람별 in-degree(keptSongs)·재생 시간(playMs)·역할과 전체 totals를 정확히 다시 계산한다.
 * - 같은 곡에 한 사람이 작곡·작사·가수로 여러 번 나와도 keptSongs는 곡당 최대 1회만 센다 (중복 집계 방지)
 */
export function recomputeDerived(state: ProfileState): ProfileState {
  const nextPeople: Record<string, ProfilePersonDoc> = {};

  for (const [pid, prev] of Object.entries(state.people)) {
    const id = safeDocId(pid);
    nextPeople[id] = {
      ...prev,
      id,
      roles: [...new Set(prev.roles)],
      keptSongs: 0,
      playMs: 0,
    };
  }

  let totalSeen = 0;
  let totalKept = 0;
  let totalPlayMs = 0;

  for (const song of Object.values(state.songs)) {
    totalSeen++;
    if (song.kept) totalKept++;
    totalPlayMs += song.playMs;

    // 한 곡 안에서 사람별 역할 합치기 (한 곡당 1번만 keptSongs·playMs 반영)
    const participants = new Map<string, { name: string; roles: Set<string> }>();
    for (const m of song.makers) {
      const id = safeDocId(m.id);
      const cur = participants.get(id) ?? { name: m.name, roles: new Set<string>() };
      for (const r of m.roles) cur.roles.add(r);
      participants.set(id, cur);
    }
    for (const sg of song.singers ?? []) {
      const id = safeDocId(sg.id);
      const cur = participants.get(id) ?? { name: sg.name, roles: new Set<string>() };
      cur.roles.add("가수");
      participants.set(id, cur);
    }

    for (const [pid, info] of participants) {
      const cur = nextPeople[pid] ?? {
        id: pid,
        name: info.name,
        roles: [],
        keptSongs: 0,
        playMs: 0,
        focus: 0,
        focusMs: 0,
        digs: 0,
        lastAt: song.lastAt,
      };
      cur.name = cur.name || info.name;
      cur.roles = [...new Set([...cur.roles, ...info.roles])];
      if (song.kept) cur.keptSongs += 1;
      cur.playMs += song.playMs;
      cur.lastAt = Math.max(cur.lastAt, song.lastAt);
      nextPeople[pid] = cur;
    }
  }

  return {
    ...state,
    people: nextPeople,
    totals: {
      songsSeen: totalSeen,
      kept: totalKept,
      playMs: totalPlayMs,
      sessions: Object.keys(state.sessions).length,
    },
  };
}

function upsertSongDoc(prev: ProfileSongDoc | undefined, input: ProfileSongInput, at: number): ProfileSongDoc {
  const id = safeDocId(input.id);
  if (!prev) {
    return {
      id,
      title: input.title,
      artist: input.artist,
      cover: input.cover ?? null,
      isrc: input.isrc ?? null,
      makers: mergeMakers([], input.makers),
      singers: mergeSingers([], input.singers),
      kept: false,
      keptAt: null,
      playMs: 0,
      plays: 0,
      skips: 0,
      lastAt: at,
    };
  }
  return {
    ...prev,
    title: input.title || prev.title,
    artist: input.artist || prev.artist,
    cover: input.cover ?? prev.cover ?? null,
    isrc: input.isrc ?? prev.isrc ?? null,
    makers: mergeMakers(prev.makers, input.makers),
    singers: mergeSingers(prev.singers ?? [], input.singers),
    lastAt: Math.max(prev.lastAt, at),
  };
}

export function recordStartSession(
  state: ProfileState,
  opts: { sessionId: string; song: ProfileSongInput; path: PathStep[]; at?: number },
): ProfileState {
  const at = opts.at ?? Date.now();
  const sid = safeDocId(opts.sessionId);
  const songId = safeDocId(opts.song.id);
  const songs = { ...state.songs, [songId]: upsertSongDoc(state.songs[songId], opts.song, at) };
  const prevSes = state.sessions[sid];
  const sessions: Record<string, ProfileSessionDoc> = {
    ...state.sessions,
    [sid]: prevSes
      ? { ...prevSes, path: opts.path.length ? opts.path : prevSes.path, endedAt: Math.max(prevSes.endedAt, at) }
      : {
          id: sid,
          startSong: {
            id: songId,
            title: opts.song.title,
            artist: opts.song.artist,
            cover: opts.song.cover ?? null,
          },
          path: opts.path,
          cards: 1,
          kept: 0,
          playMs: 0,
          startedAt: at,
          endedAt: at,
        },
  };
  return recomputeDerived({ ...state, lastSeenAt: Math.max(state.lastSeenAt, at), songs, sessions });
}

export function recordSongEnrich(state: ProfileState, song: ProfileSongInput, at = Date.now()): ProfileState {
  const songId = safeDocId(song.id);
  if (!state.songs[songId]) return state;
  const songs = { ...state.songs, [songId]: upsertSongDoc(state.songs[songId], song, at) };
  return recomputeDerived({ ...state, songs });
}

export function recordKeepSong(
  state: ProfileState,
  song: ProfileSongInput,
  opts: { sessionId?: string | null; path?: PathStep[]; at?: number } = {},
): ProfileState {
  const at = opts.at ?? Date.now();
  const songId = safeDocId(song.id);
  const prev = state.songs[songId];
  const alreadyKept = !!prev?.kept;
  const base = upsertSongDoc(prev, song, at);
  const updated: ProfileSongDoc = {
    ...base,
    kept: true,
    keptAt: alreadyKept ? (prev.keptAt ?? at) : at,
  };
  const songs = { ...state.songs, [songId]: updated };
  const sessions = { ...state.sessions };
  if (opts.sessionId && sessions[opts.sessionId]) {
    const s = sessions[opts.sessionId];
    sessions[opts.sessionId] = {
      ...s,
      cards: s.cards + (prev ? 0 : 1),
      kept: s.kept + (alreadyKept ? 0 : 1),
      path: opts.path && opts.path.length >= s.path.length ? opts.path : s.path,
      endedAt: Math.max(s.endedAt, at),
    };
  }
  return recomputeDerived({ ...state, lastSeenAt: Math.max(state.lastSeenAt, at), songs, sessions });
}

export function recordSkipSong(
  state: ProfileState,
  song: ProfileSongInput,
  opts: { sessionId?: string | null; path?: PathStep[]; at?: number } = {},
): ProfileState {
  const at = opts.at ?? Date.now();
  const songId = safeDocId(song.id);
  const prev = state.songs[songId];
  const base = upsertSongDoc(prev, song, at);
  const songs = {
    ...state.songs,
    [songId]: { ...base, skips: base.skips + 1 },
  };
  const sessions = { ...state.sessions };
  if (opts.sessionId && sessions[opts.sessionId]) {
    const s = sessions[opts.sessionId];
    sessions[opts.sessionId] = {
      ...s,
      cards: s.cards + 1,
      path: opts.path && opts.path.length >= s.path.length ? opts.path : s.path,
      endedAt: Math.max(s.endedAt, at),
    };
  }
  return recomputeDerived({ ...state, lastSeenAt: Math.max(state.lastSeenAt, at), songs, sessions });
}

export function recordPlaySong(
  state: ProfileState,
  song: ProfileSongInput,
  opts: { playMs: number; countPlay?: boolean; sessionId?: string | null; at?: number },
): ProfileState {
  const at = opts.at ?? Date.now();
  const addMs = Math.max(0, Math.round(opts.playMs));
  const addPlays = opts.countPlay ? 1 : 0;
  if (addMs === 0 && addPlays === 0) return state;
  const songId = safeDocId(song.id);
  const base = upsertSongDoc(state.songs[songId], song, at);
  const songs = {
    ...state.songs,
    [songId]: {
      ...base,
      playMs: base.playMs + addMs,
      plays: base.plays + addPlays,
    },
  };
  const sessions = { ...state.sessions };
  if (opts.sessionId && sessions[opts.sessionId]) {
    const s = sessions[opts.sessionId];
    sessions[opts.sessionId] = {
      ...s,
      playMs: s.playMs + addMs,
      endedAt: Math.max(s.endedAt, at),
    };
  }
  return recomputeDerived({ ...state, lastSeenAt: Math.max(state.lastSeenAt, at), songs, sessions });
}

export function recordPersonAction(
  state: ProfileState,
  person: { id: string; name: string; roles?: string[] },
  opts: { addFocus?: number; addFocusMs?: number; addDigs?: number; at?: number },
): ProfileState {
  const at = opts.at ?? Date.now();
  const pid = safeDocId(person.id);
  const prev = state.people[pid];
  const people: Record<string, ProfilePersonDoc> = {
    ...state.people,
    [pid]: {
      id: pid,
      name: person.name || prev?.name || "",
      roles: [...new Set([...(prev?.roles ?? []), ...(person.roles ?? [])])],
      keptSongs: prev?.keptSongs ?? 0,
      playMs: prev?.playMs ?? 0,
      focus: (prev?.focus ?? 0) + (opts.addFocus ?? 0),
      focusMs: (prev?.focusMs ?? 0) + Math.max(0, Math.round(opts.addFocusMs ?? 0)),
      digs: (prev?.digs ?? 0) + (opts.addDigs ?? 0),
      lastAt: Math.max(prev?.lastAt ?? 0, at),
    },
  };
  return { ...state, lastSeenAt: Math.max(state.lastSeenAt, at), people };
}

export function recordSessionPath(
  state: ProfileState,
  opts: { sessionId: string; path: PathStep[]; at?: number },
): ProfileState {
  const at = opts.at ?? Date.now();
  const prev = state.sessions[opts.sessionId];
  if (!prev) return state;
  return {
    ...state,
    lastSeenAt: Math.max(state.lastSeenAt, at),
    sessions: {
      ...state.sessions,
      [opts.sessionId]: {
        ...prev,
        path: opts.path.length >= prev.path.length ? opts.path : prev.path,
        endedAt: Math.max(prev.endedAt, at),
      },
    },
  };
}

/**
 * 로그인 전(localStorage) 상태와 로그인 후(Firestore) 상태를 합친다.
 * - mergeId가 이미 mergedIds에 있으면 중복 합치기를 건너뛴다
 * - 같은 곡이 양쪽에 있어도 kept·keptSongs(in-degree)·songsSeen은 중복으로 늘어나지 않는다
 */
export function mergeProfileStates(
  remote: ProfileState,
  localAnon: ProfileState,
): { state: ProfileState; skippedDuplicate: boolean } {
  const mergedIds = new Set(remote.mergedIds ?? []);
  if (localAnon.mergeId && mergedIds.has(localAnon.mergeId)) {
    return { state: remote, skippedDuplicate: true };
  }
  const hasAnonData =
    Object.keys(localAnon.songs).length > 0 ||
    Object.keys(localAnon.people).length > 0 ||
    Object.keys(localAnon.sessions).length > 0;
  if (!hasAnonData) {
    return { state: remote, skippedDuplicate: false };
  }

  const songs: Record<string, ProfileSongDoc> = { ...remote.songs };
  for (const [rawId, ls] of Object.entries(localAnon.songs)) {
    const id = safeDocId(rawId);
    const rs = songs[id];
    if (!rs) {
      songs[id] = { ...ls, id };
    } else {
      const kept = rs.kept || ls.kept;
      const keptTimes = [rs.keptAt, ls.keptAt].filter((x): x is number => typeof x === "number" && x > 0);
      songs[id] = {
        id,
        title: rs.title || ls.title,
        artist: rs.artist || ls.artist,
        cover: rs.cover ?? ls.cover ?? null,
        isrc: rs.isrc ?? ls.isrc ?? null,
        makers: mergeMakers(rs.makers, ls.makers),
        singers: mergeSingers(rs.singers ?? [], ls.singers ?? []),
        kept,
        keptAt: kept ? (keptTimes.length ? Math.min(...keptTimes) : Math.max(rs.lastAt, ls.lastAt)) : null,
        playMs: rs.playMs + ls.playMs,
        plays: rs.plays + ls.plays,
        skips: rs.skips + ls.skips,
        lastAt: Math.max(rs.lastAt, ls.lastAt),
      };
    }
  }

  const people: Record<string, ProfilePersonDoc> = { ...remote.people };
  for (const [rawId, lp] of Object.entries(localAnon.people)) {
    const id = safeDocId(rawId);
    const rp = people[id];
    if (!rp) {
      people[id] = { ...lp, id };
    } else {
      people[id] = {
        ...rp,
        name: rp.name || lp.name,
        roles: [...new Set([...rp.roles, ...lp.roles])],
        focus: rp.focus + lp.focus,
        focusMs: (rp.focusMs ?? 0) + (lp.focusMs ?? 0),
        digs: rp.digs + lp.digs,
        lastAt: Math.max(rp.lastAt, lp.lastAt),
      };
    }
  }

  const sessions: Record<string, ProfileSessionDoc> = { ...remote.sessions };
  for (const [rawId, lses] of Object.entries(localAnon.sessions)) {
    const id = safeDocId(rawId);
    const rses = sessions[id];
    if (!rses) {
      sessions[id] = { ...lses, id };
    } else {
      sessions[id] = {
        ...rses,
        path: lses.path.length > rses.path.length ? lses.path : rses.path,
        cards: Math.max(rses.cards, lses.cards),
        kept: Math.max(rses.kept, lses.kept),
        playMs: rses.playMs + lses.playMs,
        startedAt: Math.min(rses.startedAt, lses.startedAt),
        endedAt: Math.max(rses.endedAt, lses.endedAt),
      };
    }
  }

  if (localAnon.mergeId) mergedIds.add(localAnon.mergeId);

  const combined = recomputeDerived({
    mergeId: remote.mergeId,
    createdAt: Math.min(remote.createdAt || Date.now(), localAnon.createdAt || Date.now()),
    lastSeenAt: Math.max(remote.lastSeenAt, localAnon.lastSeenAt),
    totals: remote.totals,
    songs,
    people,
    sessions,
    mergedIds: [...mergedIds],
  });

  return { state: combined, skippedDuplicate: false };
}

/* ───────────── 프로필 화면(/me)·시작 화면 집계 보조 ───────────── */

export interface RankedPerson {
  id: string;
  name: string;
  roles: string[];
  keptSongs: number;
  playMs: number;
  digs: number;
  /** 이 사람과 연결된 대표 곡 ID (디깅 시작용) */
  sampleSongId?: string;
  sampleSongTitle?: string;
}

export interface RankedSong {
  id: string;
  title: string;
  artist: string;
  cover: string | null;
  kept: boolean;
  playMs: number;
  plays: number;
  /** 다시 들은 횟수 (plays - 1, 최소 0) */
  replays: number;
}

export function computeTopLists(state: ProfileState, limit = 5): {
  makers: RankedPerson[];
  singers: RankedPerson[];
  songs: RankedSong[];
} {
  // 만든 사람(핵심 크레딧) 기준 집계와 가수 기준 집계를 각각 정확히 계산
  const makerStats = new Map<string, RankedPerson>();
  const singerStats = new Map<string, RankedPerson>();

  for (const s of Object.values(state.songs)) {
    const seenMakers = new Set<string>();
    for (const m of s.makers) {
      const id = safeDocId(m.id);
      const makerRoles = m.roles.filter(isMakerRole);
      if (!makerRoles.length || seenMakers.has(id)) continue;
      seenMakers.add(id);
      const pDoc = state.people[id];
      const cur = makerStats.get(id) ?? {
        id,
        name: pDoc?.name || m.name,
        roles: [],
        keptSongs: 0,
        playMs: 0,
        digs: pDoc?.digs ?? 0,
      };
      cur.roles = [...new Set([...cur.roles, ...makerRoles])];
      if (s.kept) {
        cur.keptSongs += 1;
        if (!cur.sampleSongId) {
          cur.sampleSongId = s.id;
          cur.sampleSongTitle = s.title;
        }
      }
      cur.playMs += s.playMs;
      if (!cur.sampleSongId) {
        cur.sampleSongId = s.id;
        cur.sampleSongTitle = s.title;
      }
      makerStats.set(id, cur);
    }

    const seenSingers = new Set<string>();
    for (const sg of s.singers ?? []) {
      const id = safeDocId(sg.id);
      if (seenSingers.has(id)) continue;
      seenSingers.add(id);
      const pDoc = state.people[id];
      const cur = singerStats.get(id) ?? {
        id,
        name: pDoc?.name || sg.name,
        roles: ["가수"],
        keptSongs: 0,
        playMs: 0,
        digs: pDoc?.digs ?? 0,
      };
      if (s.kept) {
        cur.keptSongs += 1;
        if (!cur.sampleSongId) {
          cur.sampleSongId = s.id;
          cur.sampleSongTitle = s.title;
        }
      }
      cur.playMs += s.playMs;
      if (!cur.sampleSongId) {
        cur.sampleSongId = s.id;
        cur.sampleSongTitle = s.title;
      }
      singerStats.set(id, cur);
    }
  }

  // songs 문서 없이 people에만 있는 항목(예: 부분 동기화) 보강
  for (const p of Object.values(state.people)) {
    const mRoles = p.roles.filter(isMakerRole);
    if (mRoles.length && !makerStats.has(p.id) && (p.keptSongs > 0 || p.playMs > 0 || p.digs > 0)) {
      makerStats.set(p.id, {
        id: p.id,
        name: p.name,
        roles: mRoles,
        keptSongs: p.keptSongs,
        playMs: p.playMs,
        digs: p.digs,
      });
    }
    if (p.roles.includes("가수") && !singerStats.has(p.id) && (p.keptSongs > 0 || p.playMs > 0 || p.digs > 0)) {
      singerStats.set(p.id, {
        id: p.id,
        name: p.name,
        roles: ["가수"],
        keptSongs: p.keptSongs,
        playMs: p.playMs,
        digs: p.digs,
      });
    }
  }

  const byPersonRank = (a: RankedPerson, b: RankedPerson) =>
    b.keptSongs - a.keptSongs || b.playMs - a.playMs || b.digs - a.digs || a.name.localeCompare(b.name);

  const makers = [...makerStats.values()]
    .filter((p) => p.keptSongs > 0 || p.playMs > 0)
    .sort(byPersonRank)
    .slice(0, limit);

  const singers = [...singerStats.values()]
    .filter((p) => p.keptSongs > 0 || p.playMs > 0)
    .sort(byPersonRank)
    .slice(0, limit);

  const songs: RankedSong[] = Object.values(state.songs)
    .filter((s) => s.playMs > 0 || s.plays > 0 || s.kept)
    .map((s) => ({
      id: s.id,
      title: s.title,
      artist: s.artist,
      cover: s.cover,
      kept: s.kept,
      playMs: s.playMs,
      plays: s.plays,
      replays: Math.max(0, s.plays - 1),
    }))
    // playMs + 다시 들은 횟수(1회당 30초 가중) 우선, 같으면 담은 곡·최근 순
    .sort(
      (a, b) =>
        b.playMs + b.replays * 30_000 - (a.playMs + a.replays * 30_000) ||
        b.replays - a.replays ||
        Number(b.kept) - Number(a.kept) ||
        a.title.localeCompare(b.title),
    )
    .slice(0, limit);

  return { makers, singers, songs };
}

export interface GraphPersonNode {
  kind: "person";
  id: string;
  name: string;
  roles: string[];
  primaryRole: "작곡" | "작사" | "편곡" | "프로듀서" | "가수";
  keptSongs: number;
  playMs: number;
  sampleSongId?: string;
}

export interface GraphSongNode {
  kind: "song";
  id: string;
  title: string;
  artist: string;
  cover: string | null;
}

export type GraphNode = GraphPersonNode | GraphSongNode;

export interface GraphEdge {
  source: string;
  target: string;
  role: string;
}

function pickPrimaryRole(roles: string[]): GraphPersonNode["primaryRole"] {
  if (roles.includes("작곡") || roles.includes("작사·작곡")) return "작곡";
  if (roles.includes("작사")) return "작사";
  if (roles.includes("편곡")) return "편곡";
  if (roles.includes("프로듀서")) return "프로듀서";
  return "가수";
}

/**
 * 내 음악을 만든 사람 지도 데이터:
 * - 담은 곡과 그 곡의 크레딧 인물(만든 사람 + 가수), 사람 노드는 keptSongs(in-degree) 상위 maxPeople명(30명)만
 */
export function buildCreditGraph(
  state: ProfileState,
  maxPeople = 30,
): { nodes: GraphNode[]; edges: GraphEdge[]; keptSongCount: number } {
  const keptSongs = Object.values(state.songs).filter((s) => s.kept);
  if (keptSongs.length < 3) {
    return { nodes: [], edges: [], keptSongCount: keptSongs.length };
  }

  const personAgg = new Map<
    string,
    { id: string; name: string; roles: Set<string>; keptCount: number; playMs: number; sampleSongId: string }
  >();
  const rawEdges: Array<{ personNodeId: string; songNodeId: string; personRawId: string; role: string }> = [];

  for (const s of keptSongs) {
    const songNodeId = `s:${s.id}`;
    const perSong = new Map<string, { name: string; roles: string[] }>();
    for (const m of s.makers) {
      const pid = safeDocId(m.id);
      const prev = perSong.get(pid);
      perSong.set(pid, { name: m.name, roles: [...new Set([...(prev?.roles ?? []), ...m.roles])] });
    }
    for (const sg of s.singers ?? []) {
      const pid = safeDocId(sg.id);
      const prev = perSong.get(pid);
      perSong.set(pid, { name: sg.name, roles: [...new Set([...(prev?.roles ?? []), "가수"])] });
    }
    for (const [pid, info] of perSong) {
      const cur = personAgg.get(pid) ?? {
        id: pid,
        name: state.people[pid]?.name || info.name,
        roles: new Set<string>(),
        keptCount: 0,
        playMs: state.people[pid]?.playMs ?? 0,
        sampleSongId: s.id,
      };
      info.roles.forEach((r) => cur.roles.add(r));
      cur.keptCount += 1;
      personAgg.set(pid, cur);
      rawEdges.push({
        personNodeId: `p:${pid}`,
        songNodeId,
        personRawId: pid,
        role: info.roles[0] ?? "크레딧",
      });
    }
  }

  const topPeople = [...personAgg.values()]
    .sort((a, b) => b.keptCount - a.keptCount || b.playMs - a.playMs || a.name.localeCompare(b.name))
    .slice(0, maxPeople);

  const allowedPeople = new Set(topPeople.map((p) => p.id));
  const edges: GraphEdge[] = rawEdges
    .filter((e) => allowedPeople.has(e.personRawId))
    .map((e) => ({ source: e.personNodeId, target: e.songNodeId, role: e.role }));

  const connectedSongIds = new Set(edges.map((e) => e.target));
  const songNodes: GraphSongNode[] = keptSongs
    .filter((s) => connectedSongIds.has(`s:${s.id}`))
    .map((s) => ({
      kind: "song",
      id: `s:${s.id}`,
      title: s.title,
      artist: s.artist,
      cover: s.cover,
    }));

  const personNodes: GraphPersonNode[] = topPeople.map((p) => {
    const roles = [...p.roles];
    return {
      kind: "person",
      id: `p:${p.id}`,
      name: p.name,
      roles,
      primaryRole: pickPrimaryRole(roles),
      keptSongs: p.keptCount,
      playMs: p.playMs,
      sampleSongId: p.sampleSongId,
    };
  });

  return {
    nodes: [...personNodes, ...songNodes],
    edges,
    keptSongCount: keptSongs.length,
  };
}

export function longestSessionPath(state: ProfileState): PathStep[] {
  let best: PathStep[] = [];
  for (const s of Object.values(state.sessions)) {
    if (s.path.length > best.length) best = s.path;
  }
  return best;
}

export function mostFocusedPerson(
  state: ProfileState,
): { id: string; name: string; focusMs: number; focus: number } | null {
  const candidates = Object.values(state.people).filter((p) => (p.focusMs ?? 0) > 0 || p.focus > 0);
  if (!candidates.length) return null;
  candidates.sort((a, b) => (b.focusMs ?? 0) - (a.focusMs ?? 0) || b.focus - a.focus || b.keptSongs - a.keptSongs);
  const top = candidates[0];
  return { id: top.id, name: top.name, focusMs: top.focusMs ?? 0, focus: top.focus };
}

export function formatPlayDuration(ms: number): string {
  if (ms <= 0) return "0초";
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 60) return `${totalSec}초`;
  const min = Math.floor(totalSec / 60);
  if (min < 60) return `${min}분`;
  const hr = Math.floor(min / 60);
  const rem = min % 60;
  return rem > 0 ? `${hr}시간 ${rem}분` : `${hr}시간`;
}
