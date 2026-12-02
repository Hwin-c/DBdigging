import { PERFORMER_ROLE, type PathStep } from "../deck";
import { artistChips } from "../filters";
import type { NoteItem } from "../note";
import type {
  ProfileMaker,
  ProfilePersonDoc,
  ProfileSessionDoc,
  ProfileSettings,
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
    settings: { showKeptInDig: false },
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
      const geniusId = cur.geniusId ?? m.geniusId;
      map.set(id, { id, name: cur.name || m.name, roles, ...(geniusId ? { geniusId } : {}) });
    } else {
      map.set(id, {
        id,
        name: m.name.trim(),
        roles: [...new Set(m.roles)],
        ...(m.geniusId ? { geniusId: m.geniusId } : {}),
      });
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
 * - 이미 저장된 인물 사진(image)·geniusId·집중/디깅 횟수는 보존한다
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

    const participants = new Map<string, { name: string; roles: Set<string>; geniusId?: number }>();
    for (const m of song.makers) {
      const id = safeDocId(m.id);
      const cur = participants.get(id) ?? { name: m.name, roles: new Set<string>(), geniusId: m.geniusId };
      for (const r of m.roles) cur.roles.add(r);
      if (m.geniusId && !cur.geniusId) cur.geniusId = m.geniusId;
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
      if (info.geniusId && !cur.geniusId) cur.geniusId = info.geniusId;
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
      releaseGroupId: input.releaseGroupId ?? null,
      isrc: input.isrc ?? null,
      makers: mergeMakers([], input.makers),
      singers: mergeSingers([], input.singers),
      kept: false,
      keptAt: null,
      likes: 0,
      playMs: 0,
      plays: 0,
      skips: 0,
      lastAt: at,
    };
  }
  return {
    ...prev,
    likes: prev.likes ?? (prev.kept ? 1 : 0),
    title: input.title || prev.title,
    artist: input.artist || prev.artist,
    cover: input.cover ?? prev.cover ?? null,
    releaseGroupId: input.releaseGroupId ?? prev.releaseGroupId ?? null,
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
  opts: { sessionId?: string | null; path?: PathStep[]; addLikeIfAlreadyKept?: boolean; at?: number } = {},
): ProfileState {
  const at = opts.at ?? Date.now();
  const songId = safeDocId(song.id);
  const prev = state.songs[songId];
  const alreadyKept = !!prev?.kept;
  const base = upsertSongDoc(prev, song, at);
  const prevLikes = alreadyKept ? Math.max(1, prev.likes ?? 1) : 0;
  const nextLikes = alreadyKept
    ? opts.addLikeIfAlreadyKept
      ? prevLikes + 1
      : prevLikes
    : 1;
  const updated: ProfileSongDoc = {
    ...base,
    kept: true,
    keptAt: alreadyKept ? (prev.keptAt ?? at) : at,
    likes: nextLikes,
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

/** 디깅 노트에서 곡을 지웠을 때: kept=false, likes=0으로 바꾸고 연결된 사람들의 keptSongs(in-degree)를 줄인다 */
export function recordUnkeepSong(state: ProfileState, rawSongId: string, at = Date.now()): ProfileState {
  const songId = safeDocId(rawSongId);
  const prev = state.songs[songId];
  if (!prev || !prev.kept) return state;
  const songs = {
    ...state.songs,
    [songId]: {
      ...prev,
      kept: false,
      keptAt: null,
      likes: 0,
      lastAt: Math.max(prev.lastAt, at),
    },
  };
  return recomputeDerived({ ...state, lastSeenAt: Math.max(state.lastSeenAt, at), songs });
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
  person: { id: string; name: string; roles?: string[]; geniusId?: number },
  opts: { addFocus?: number; addFocusMs?: number; addDigs?: number; at?: number },
): ProfileState {
  const at = opts.at ?? Date.now();
  const pid = safeDocId(person.id);
  const prev = state.people[pid];
  const geniusId = person.geniusId ?? prev?.geniusId;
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
      ...(geniusId ? { geniusId } : {}),
      ...(prev?.image !== undefined ? { image: prev.image } : {}),
    },
  };
  return { ...state, lastSeenAt: Math.max(state.lastSeenAt, at), people };
}

export function recordPersonImage(
  state: ProfileState,
  rawPersonId: string,
  image: string | null,
  links?: { spotifyId?: string | null; spotifyUrl?: string | null; geniusUrl?: string | null },
): ProfileState {
  const pid = safeDocId(rawPersonId);
  const prev = state.people[pid];
  if (!prev) return state;
  const nextSpId = links?.spotifyId !== undefined ? links.spotifyId : prev.spotifyId;
  const nextSpUrl = links?.spotifyUrl !== undefined ? links.spotifyUrl : prev.spotifyUrl;
  const nextGnUrl = links?.geniusUrl !== undefined ? links.geniusUrl : prev.geniusUrl;
  if (
    prev.image === image &&
    prev.spotifyId === nextSpId &&
    prev.spotifyUrl === nextSpUrl &&
    prev.geniusUrl === nextGnUrl
  ) {
    return state;
  }
  return {
    ...state,
    people: {
      ...state.people,
      [pid]: {
        ...prev,
        image,
        ...(nextSpId !== undefined ? { spotifyId: nextSpId } : {}),
        ...(nextSpUrl !== undefined ? { spotifyUrl: nextSpUrl } : {}),
        ...(nextGnUrl !== undefined ? { geniusUrl: nextGnUrl } : {}),
      },
    },
  };
}

export function recordProfileSettings(state: ProfileState, patch: Partial<ProfileSettings>): ProfileState {
  const next: ProfileSettings = {
    showKeptInDig: patch.showKeptInDig ?? state.settings?.showKeptInDig ?? false,
  };
  if ((state.settings?.showKeptInDig ?? false) === next.showKeptInDig) return state;
  return { ...state, settings: next };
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

const normLoose = (s: string) => s.toLowerCase().normalize("NFKC").replace(/[\s\p{P}\p{S}]+/gu, "");

/** NoteItem 하나를 ProfileSongInput으로 변환 */
export function noteItemToSongInput(it: NoteItem): ProfileSongInput {
  const makerMap = new Map<string, ProfileMaker>();
  const singerMap = new Map<string, ProfileSinger>();
  const makerByNorm = new Map<string, string>();

  for (const p of it.people ?? []) {
    const pid = safeDocId(p.id);
    if (!pid || !p.name?.trim()) continue;
    if (p.role === PERFORMER_ROLE || p.role === "가수") {
      if (!singerMap.has(pid)) singerMap.set(pid, { id: pid, name: p.name.trim() });
    } else {
      const cur = makerMap.get(pid);
      const role = p.role || "작곡";
      if (cur) {
        cur.roles = [...new Set([...cur.roles, role])];
      } else {
        makerMap.set(pid, { id: pid, name: p.name.trim(), roles: [role] });
        const nk = normLoose(p.name);
        if (nk) makerByNorm.set(nk, pid);
      }
    }
  }

  for (const chip of artistChips(it.artist)) {
    const nk = normLoose(chip);
    const existingSinger = [...singerMap.values()].find((s) => normLoose(s.name) === nk);
    if (existingSinger) continue;
    const sameMakerId = nk ? makerByNorm.get(nk) : undefined;
    const sid = sameMakerId ?? safeDocId(`sg:${chip}`);
    if (!singerMap.has(sid)) singerMap.set(sid, { id: sid, name: chip });
  }

  return {
    id: safeDocId(it.id),
    title: it.title,
    artist: it.artist,
    cover: it.cover ?? null,
    releaseGroupId: it.releaseGroupId ?? null,
    isrc: it.isrc ?? null,
    makers: [...makerMap.values()],
    singers: [...singerMap.values()],
  };
}

export const LEGACY_NOTE_MERGE_ID = "legacy_note_v1";

/**
 * 기존 디깅 노트(localStorage dig:note) 전체를 계정 songs(kept=true)로 1회 합친다.
 * - mergeKey가 이미 mergedIds에 있으면 중복 합치기를 건너뛴다 (force=true면 미반영 곡만 보충)
 * - 노트에 저장된 만든 사람 정보로 people.keptSongs(in-degree)도 다시 계산한다
 */
export function mergeNoteItemsIntoProfile(
  state: ProfileState,
  noteItems: NoteItem[],
  opts: { mergeKey?: string; force?: boolean; now?: number } = {},
): { state: ProfileState; mergedCount: number; skippedDuplicate: boolean } {
  const mergeKey = opts.mergeKey ?? LEGACY_NOTE_MERGE_ID;
  const now = opts.now ?? Date.now();
  const mergedIds = new Set(state.mergedIds ?? []);

  if (!opts.force && mergeKey && mergedIds.has(mergeKey)) {
    return { state, mergedCount: 0, skippedDuplicate: true };
  }
  if (!noteItems.length) {
    return { state, mergedCount: 0, skippedDuplicate: false };
  }

  const songs: Record<string, ProfileSongDoc> = { ...state.songs };
  let mergedCount = 0;

  for (const it of noteItems) {
    if (!it?.id || !it.title) continue;
    const input = noteItemToSongInput(it);
    const sid = input.id;
    const prev = songs[sid];
    const addedAt = typeof it.addedAt === "number" && it.addedAt > 0 ? it.addedAt : now;
    // force 재계산일 때 이미 kept=false로 명시적으로 지운 곡(prev 존재 & !prev.kept)은 되살리지 않음
    if (opts.force && prev && !prev.kept) continue;
    if (!prev || !prev.kept) mergedCount++;
    const base = upsertSongDoc(prev, input, addedAt);
    const itemLikes = Math.max(1, it.likes ?? 1);
    songs[sid] = {
      ...base,
      kept: true,
      keptAt: prev?.kept && prev.keptAt ? Math.min(prev.keptAt, addedAt) : addedAt,
      likes: prev?.kept ? Math.max(prev.likes ?? 1, itemLikes) : itemLikes,
      fromLegacyNote: prev ? Boolean(prev.fromLegacyNote && prev.playMs === 0) : true,
    };
  }

  if (mergeKey) mergedIds.add(mergeKey);

  const next = recomputeDerived({
    ...state,
    lastSeenAt: Math.max(state.lastSeenAt, now),
    songs,
    mergedIds: [...mergedIds],
  });

  return { state: next, mergedCount, skippedDuplicate: false };
}

/** 로그인 상태에서 디깅 노트 목록을 프로필의 kept=true 곡들로부터 만든다 */
export function profileSongsToNoteItems(state: ProfileState): NoteItem[] {
  return Object.values(state.songs)
    .filter((s) => s.kept)
    .sort((a, b) => (b.keptAt ?? b.lastAt) - (a.keptAt ?? a.lastAt) || a.title.localeCompare(b.title))
    .map((s) => ({
      id: s.id,
      title: s.title,
      artist: s.artist,
      releaseGroupId: s.releaseGroupId ?? undefined,
      isrc: s.isrc ?? undefined,
      cover: s.cover ?? undefined,
      people: [
        ...s.makers.map((m) => ({ id: m.id, name: m.name, role: m.roles[0] ?? "작곡" })),
        ...(s.makers.length === 0
          ? (s.singers ?? []).map((sg) => ({ id: sg.id, name: sg.name, role: PERFORMER_ROLE }))
          : []),
      ],
      addedAt: s.keptAt ?? s.lastAt,
      likes: Math.max(1, s.likes || 1),
    }));
}

/**
 * 로그인 전(localStorage) 상태와 로그인 후(Firestore) 상태를 합친다.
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
        releaseGroupId: rs.releaseGroupId ?? ls.releaseGroupId ?? null,
        isrc: rs.isrc ?? ls.isrc ?? null,
        makers: mergeMakers(rs.makers, ls.makers),
        singers: mergeSingers(rs.singers ?? [], ls.singers ?? []),
        kept,
        keptAt: kept ? (keptTimes.length ? Math.min(...keptTimes) : Math.max(rs.lastAt, ls.lastAt)) : null,
        likes: kept ? Math.max(1, rs.likes ?? 0, ls.likes ?? 0) : 0,
        ...(rs.fromLegacyNote && ls.playMs === 0 && rs.playMs === 0 ? { fromLegacyNote: true } : {}),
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
      const geniusId = rp.geniusId ?? lp.geniusId;
      const image = rp.image !== undefined ? rp.image : lp.image;
      const spotifyId = rp.spotifyId !== undefined ? rp.spotifyId : lp.spotifyId;
      const spotifyUrl = rp.spotifyUrl !== undefined ? rp.spotifyUrl : lp.spotifyUrl;
      const geniusUrl = rp.geniusUrl !== undefined ? rp.geniusUrl : lp.geniusUrl;
      people[id] = {
        ...rp,
        name: rp.name || lp.name,
        roles: [...new Set([...rp.roles, ...lp.roles])],
        focus: rp.focus + lp.focus,
        focusMs: (rp.focusMs ?? 0) + (lp.focusMs ?? 0),
        digs: rp.digs + lp.digs,
        lastAt: Math.max(rp.lastAt, lp.lastAt),
        ...(geniusId ? { geniusId } : {}),
        ...(image !== undefined ? { image } : {}),
        ...(spotifyId !== undefined ? { spotifyId } : {}),
        ...(spotifyUrl !== undefined ? { spotifyUrl } : {}),
        ...(geniusUrl !== undefined ? { geniusUrl } : {}),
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
    settings: {
      showKeptInDig: remote.settings?.showKeptInDig ?? localAnon.settings?.showKeptInDig ?? false,
    },
    songs,
    people,
    sessions,
    mergedIds: [...mergedIds],
  });

  return { state: combined, skippedDuplicate: false };
}

/* ───────────── 프로필 화면(/me)·시작 화면·네트워크 지표 집계 ───────────── */

export interface RankedPerson {
  id: string;
  name: string;
  roles: string[];
  keptSongs: number;
  playMs: number;
  digs: number;
  image?: string | null;
  geniusId?: number;
  spotifyId?: string | null;
  spotifyUrl?: string | null;
  geniusUrl?: string | null;
  /** 이 사람과 연결된 대표 곡 ID (디깅 시작용) */
  sampleSongId?: string;
  sampleSongTitle?: string;
}

export interface RankedSong {
  id: string;
  title: string;
  artist: string;
  cover: string | null;
  releaseGroupId?: string | null;
  isrc?: string | null;
  kept: boolean;
  keptAt: number | null;
  likes: number;
  fromLegacyNote?: boolean;
  playMs: number;
  plays: number;
  /** 다시 들은 횟수 (plays - 1, 최소 0) */
  replays: number;
}

/**
 * Top 5 계산:
 * - 곡: 담은 곡(kept=true)만 대상 (탐색만 한 곡 제외), 좋아요(likes) → 재생 시간(playMs) → 다시 듣기(replays) → 최근 담은 순
 * - 만든 사람 / 가수: 담은 곡 수(keptSongs) 우선, 같으면 재생 시간(playMs) 순
 */
export function computeTopLists(state: ProfileState, limit = 5): {
  makers: RankedPerson[];
  singers: RankedPerson[];
  songs: RankedSong[];
} {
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
        image: pDoc?.image,
        geniusId: pDoc?.geniusId ?? m.geniusId,
        spotifyId: pDoc?.spotifyId,
        spotifyUrl: pDoc?.spotifyUrl,
        geniusUrl: pDoc?.geniusUrl,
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
        image: pDoc?.image,
        geniusId: pDoc?.geniusId,
        spotifyId: pDoc?.spotifyId,
        spotifyUrl: pDoc?.spotifyUrl,
        geniusUrl: pDoc?.geniusUrl,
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

  for (const p of Object.values(state.people)) {
    const mRoles = p.roles.filter(isMakerRole);
    if (mRoles.length && !makerStats.has(p.id) && p.keptSongs > 0) {
      makerStats.set(p.id, {
        id: p.id,
        name: p.name,
        roles: mRoles,
        keptSongs: p.keptSongs,
        playMs: p.playMs,
        digs: p.digs,
        image: p.image,
        geniusId: p.geniusId,
        spotifyId: p.spotifyId,
        spotifyUrl: p.spotifyUrl,
        geniusUrl: p.geniusUrl,
      });
    }
    if (p.roles.includes("가수") && !singerStats.has(p.id) && p.keptSongs > 0) {
      singerStats.set(p.id, {
        id: p.id,
        name: p.name,
        roles: ["가수"],
        keptSongs: p.keptSongs,
        playMs: p.playMs,
        digs: p.digs,
        image: p.image,
        geniusId: p.geniusId,
        spotifyId: p.spotifyId,
        spotifyUrl: p.spotifyUrl,
        geniusUrl: p.geniusUrl,
      });
    }
  }

  const byPersonRank = (a: RankedPerson, b: RankedPerson) =>
    b.keptSongs - a.keptSongs || b.playMs - a.playMs || b.digs - a.digs || a.name.localeCompare(b.name);

  const makers = [...makerStats.values()]
    .filter((p) => p.keptSongs > 0)
    .sort(byPersonRank)
    .slice(0, limit);

  const singers = [...singerStats.values()]
    .filter((p) => p.keptSongs > 0)
    .sort(byPersonRank)
    .slice(0, limit);

  // 탐색만 한 곡(kept=false)은 제외하고 담은 곡만 좋아요(likes) → 재생 시간 → 다시 듣기 → 최근 담은 순
  const songs: RankedSong[] = Object.values(state.songs)
    .filter((s) => s.kept)
    .map((s) => ({
      id: s.id,
      title: s.title,
      artist: s.artist,
      cover: s.cover,
      releaseGroupId: s.releaseGroupId ?? null,
      isrc: s.isrc ?? null,
      kept: s.kept,
      keptAt: s.keptAt,
      likes: Math.max(1, s.likes || 1),
      fromLegacyNote: Boolean(s.fromLegacyNote && s.playMs === 0),
      playMs: s.playMs,
      plays: s.plays,
      replays: Math.max(0, s.plays - 1),
    }))
    .sort(
      (a, b) =>
        b.likes - a.likes ||
        b.playMs - a.playMs ||
        b.replays - a.replays ||
        (b.keptAt ?? 0) - (a.keptAt ?? 0) ||
        a.title.localeCompare(b.title),
    )
    .slice(0, limit);

  return { makers, singers, songs };
}

function hasBatchim(word: string): boolean {
  const ch = word.trim().charCodeAt(word.trim().length - 1) - 0xac00;
  return ch >= 0 && ch < 11172 && ch % 28 !== 0;
}

function josaWa(word: string): string {
  return hasBatchim(word) ? "과" : "와";
}

function josaReul(word: string): string {
  return hasBatchim(word) ? "을" : "를";
}

/** 맨 위 한 문장 요약: "당신이 담은 곡은 OO와 OO를 중심으로 모여 있어요" */
export function buildProfileHeadline(state: ProfileState): string | null {
  const top = computeTopLists(state, 2);
  const focusPeople = top.makers.length > 0 ? top.makers : top.singers;
  if (focusPeople.length === 0) return null;
  if (focusPeople.length === 1) {
    const a = focusPeople[0].name;
    return `당신이 담은 곡은 ${a}${josaReul(a)} 중심으로 모여 있어요`;
  }
  const a = focusPeople[0].name;
  const b = focusPeople[1].name;
  return `당신이 담은 곡은 ${a}${josaWa(a)} ${b}${josaReul(b)} 중심으로 모여 있어요`;
}

export type PersonRoleFilter = "all" | "maker" | "singer";

export function matchesPersonRoleFilter(roles: string[], filter: PersonRoleFilter): boolean {
  if (filter === "maker") return roles.some(isMakerRole);
  if (filter === "singer") return roles.includes("가수");
  return true;
}

/** 쉽게 보기 표지 띠: 같은 앨범(같은 cover URL 또는 같은 releaseGroupId)은 한 장만 남긴다 */
export function dedupeAlbumCovers<
  T extends { id: string; cover?: string | null; releaseGroupId?: string | null },
>(songs: T[], limit = 6): T[] {
  const seenRg = new Set<string>();
  const seenCover = new Set<string>();
  const out: T[] = [];
  for (const s of songs) {
    const rg = s.releaseGroupId?.trim();
    const cv = s.cover?.trim();
    if (rg && seenRg.has(rg)) continue;
    if (cv && seenCover.has(cv)) continue;
    if (rg) seenRg.add(rg);
    if (cv) seenCover.add(cv);
    out.push(s);
    if (out.length >= limit) break;
  }
  return out;
}

export interface EasyPersonRow {
  id: string;
  name: string;
  roles: string[];
  keptSongs: number;
  playMs: number;
  image?: string | null;
  geniusId?: number;
  spotifyId?: string | null;
  spotifyUrl?: string | null;
  geniusUrl?: string | null;
  sampleSongId?: string;
  songs: Array<{
    id: string;
    title: string;
    artist: string;
    cover: string | null;
    releaseGroupId?: string | null;
    isrc?: string | null;
  }>;
}

/** 쉽게 보기 목록: keptSongs 순 상위 인물(최대 maxPeople명)과 각자가 참여한 담은 곡 목록 */
export function computeEasyPeople(
  state: ProfileState,
  maxPeople = 30,
  roleFilter: PersonRoleFilter = "all",
): EasyPersonRow[] {
  const keptSongs = Object.values(state.songs)
    .filter((s) => s.kept)
    .sort((a, b) => (b.keptAt ?? b.lastAt) - (a.keptAt ?? a.lastAt));

  const map = new Map<string, EasyPersonRow>();

  for (const s of keptSongs) {
    const perSong = new Map<string, { name: string; roles: string[]; geniusId?: number }>();
    for (const m of s.makers) {
      const pid = safeDocId(m.id);
      const prev = perSong.get(pid);
      perSong.set(pid, {
        name: m.name,
        roles: [...new Set([...(prev?.roles ?? []), ...m.roles])],
        geniusId: prev?.geniusId ?? m.geniusId,
      });
    }
    for (const sg of s.singers ?? []) {
      const pid = safeDocId(sg.id);
      const prev = perSong.get(pid);
      perSong.set(pid, {
        name: sg.name,
        roles: [...new Set([...(prev?.roles ?? []), "가수"])],
        geniusId: prev?.geniusId,
      });
    }
    for (const [pid, info] of perSong) {
      if (!matchesPersonRoleFilter(info.roles, roleFilter)) continue;
      const pDoc = state.people[pid];
      const cur: EasyPersonRow = map.get(pid) ?? {
        id: pid,
        name: pDoc?.name || info.name,
        roles: [],
        keptSongs: 0,
        playMs: pDoc?.playMs ?? 0,
        image: pDoc?.image,
        geniusId: pDoc?.geniusId ?? info.geniusId,
        spotifyId: pDoc?.spotifyId,
        spotifyUrl: pDoc?.spotifyUrl,
        geniusUrl: pDoc?.geniusUrl,
        sampleSongId: s.id,
        songs: [],
      };
      cur.roles = [...new Set([...cur.roles, ...info.roles])];
      cur.keptSongs += 1;
      cur.songs.push({
        id: s.id,
        title: s.title,
        artist: s.artist,
        cover: s.cover,
        releaseGroupId: s.releaseGroupId ?? null,
        isrc: s.isrc ?? null,
      });
      map.set(pid, cur);
    }
  }

  const hasCoreRole = (r: EasyPersonRow) => r.roles.some(isMakerRole);
  return [...map.values()]
    .filter((r) => matchesPersonRoleFilter(r.roles, roleFilter))
    .sort(
      (a, b) =>
        b.keptSongs - a.keptSongs ||
        Number(hasCoreRole(b)) - Number(hasCoreRole(a)) ||
        b.playMs - a.playMs ||
        a.name.localeCompare(b.name),
    )
    .slice(0, maxPeople);
}

export interface GraphPersonNode {
  kind: "person";
  id: string;
  rawId: string;
  name: string;
  roles: string[];
  keptSongs: number;
  playMs: number;
  image?: string | null;
  geniusId?: number;
  spotifyId?: string | null;
  spotifyUrl?: string | null;
  geniusUrl?: string | null;
  sampleSongId?: string;
  songTitles: string[];
}

export interface GraphSongNode {
  kind: "song";
  id: string;
  rawId: string;
  title: string;
  artist: string;
  cover: string | null;
  releaseGroupId?: string | null;
  isrc?: string | null;
}

export type GraphNode = GraphPersonNode | GraphSongNode;

export interface GraphEdge {
  source: string;
  target: string;
  role: string;
}

/**
 * 연결 지도 데이터:
 * - minKeptSongs: 기본 2 (keptSongs 2 이상인 사람만), "모두 보기"면 1 (상위 30명까지)
 * - roleFilter: 전체 | 만든 사람 | 부른 사람
 */
export function buildCreditGraph(
  state: ProfileState,
  maxPeople = 30,
  minKeptSongs = 1,
  roleFilter: PersonRoleFilter = "all",
): { nodes: GraphNode[]; edges: GraphEdge[]; keptSongCount: number; totalQualifiedAll: number } {
  const keptSongs = Object.values(state.songs).filter((s) => s.kept);
  if (keptSongs.length < 3) {
    return { nodes: [], edges: [], keptSongCount: keptSongs.length, totalQualifiedAll: 0 };
  }

  const easyAll = computeEasyPeople(state, maxPeople, roleFilter);
  const filteredPeople = easyAll.filter((p) => p.keptSongs >= minKeptSongs);

  const allowedPeople = new Set(filteredPeople.map((p) => p.id));
  const edges: GraphEdge[] = [];
  const connectedSongIds = new Set<string>();

  for (const p of filteredPeople) {
    for (const s of p.songs) {
      if (!allowedPeople.has(p.id)) continue;
      edges.push({ source: `p:${p.id}`, target: `s:${s.id}`, role: p.roles[0] ?? "크레딧" });
      connectedSongIds.add(s.id);
    }
  }

  const songNodes: GraphSongNode[] = keptSongs
    .filter((s) => connectedSongIds.has(s.id))
    .map((s) => ({
      kind: "song",
      id: `s:${s.id}`,
      rawId: s.id,
      title: s.title,
      artist: s.artist,
      cover: s.cover,
      releaseGroupId: s.releaseGroupId ?? null,
      isrc: s.isrc ?? null,
    }));

  const personNodes: GraphPersonNode[] = filteredPeople.map((p) => ({
    kind: "person",
    id: `p:${p.id}`,
    rawId: p.id,
    name: p.name,
    roles: p.roles,
    keptSongs: p.keptSongs,
    playMs: p.playMs,
    image: p.image,
    geniusId: p.geniusId,
    spotifyId: p.spotifyId,
    spotifyUrl: p.spotifyUrl,
    geniusUrl: p.geniusUrl,
    sampleSongId: p.sampleSongId,
    songTitles: p.songs.map((s) => s.title),
  }));

  return {
    nodes: [...personNodes, ...songNodes],
    edges,
    keptSongCount: keptSongs.length,
    totalQualifiedAll: easyAll.length,
  };
}

/**
 * 재생 기록 시작 시점 및 예전 노트 병합 곡(재생 기록 없음) 개수:
 * 예: "들은 시간 3분 · 12/2부터 기록"
 */
export function playTrackedSince(state: ProfileState): {
  sinceLabel: string | null;
  legacyNoPlayCount: number;
} {
  let legacyNoPlayCount = 0;
  let earliestTracked = Number.POSITIVE_INFINITY;

  for (const s of Object.values(state.songs)) {
    if (s.kept && s.fromLegacyNote && s.playMs === 0) {
      legacyNoPlayCount++;
    } else if (s.lastAt > 0 && !s.fromLegacyNote) {
      earliestTracked = Math.min(earliestTracked, s.lastAt);
    }
  }
  for (const ses of Object.values(state.sessions)) {
    if (ses.startedAt > 0) earliestTracked = Math.min(earliestTracked, ses.startedAt);
  }
  if (!Number.isFinite(earliestTracked) && state.createdAt > 0) {
    earliestTracked = state.createdAt;
  }
  if (!Number.isFinite(earliestTracked) || earliestTracked <= 0) {
    return { sinceLabel: null, legacyNoPlayCount };
  }
  const d = new Date(earliestTracked);
  if (Number.isNaN(d.getTime())) return { sinceLabel: null, legacyNoPlayCount };
  return {
    sinceLabel: `${d.getMonth() + 1}/${d.getDate()}부터 기록`,
    legacyNoPlayCount,
  };
}

export interface BridgePerson {
  id: string;
  name: string;
  roles: string[];
  singerCount: number;
  singers: string[];
  keptSongs: number;
}

export interface NetworkMetrics {
  /** 연결 수(in-degree) 상위 인물 */
  topDegree: Array<{ id: string; name: string; roles: string[]; keptSongs: number }>;
  /** 다리 역할: 서로 다른 가수의 담은 곡을 2명 이상 잇는 만든 사람 (가수 수 순) */
  bridges: BridgePerson[];
  /** 묶음 수: 담은 곡과 크레딧 인물로 이루어진 연결 덩어리(connected components) 수 */
  componentCount: number;
}

/** "네트워크로 보면" 지표 3가지 계산 */
export function computeNetworkMetrics(state: ProfileState, limit = 5): NetworkMetrics {
  const keptSongs = Object.values(state.songs).filter((s) => s.kept);
  const easy = computeEasyPeople(state, 100);

  const topDegree = easy.slice(0, limit).map((p) => ({
    id: p.id,
    name: p.name,
    roles: p.roles,
    keptSongs: p.keptSongs,
  }));

  // 다리 역할: 만든 사람(작곡·작사·편곡·프로듀서) 중 만든 담은 곡들의 대표 가수 수가 2 이상인 사람
  const bridgeMap = new Map<
    string,
    { id: string; name: string; roles: Set<string>; singersByNorm: Map<string, string>; keptSongs: number }
  >();

  for (const s of keptSongs) {
    const primarySinger = (s.singers?.[0]?.name || artistChips(s.artist)[0] || s.artist).trim();
    const singerKey = normLoose(primarySinger);
    if (!singerKey) continue;

    const seenMakers = new Set<string>();
    for (const m of s.makers) {
      const mRoles = m.roles.filter(isMakerRole);
      if (!mRoles.length) continue;
      const pid = safeDocId(m.id);
      if (seenMakers.has(pid)) continue;
      seenMakers.add(pid);

      const pDoc = state.people[pid];
      const cur = bridgeMap.get(pid) ?? {
        id: pid,
        name: pDoc?.name || m.name,
        roles: new Set<string>(),
        singersByNorm: new Map<string, string>(),
        keptSongs: 0,
      };
      mRoles.forEach((r) => cur.roles.add(r));
      if (!cur.singersByNorm.has(singerKey)) cur.singersByNorm.set(singerKey, primarySinger);
      cur.keptSongs += 1;
      bridgeMap.set(pid, cur);
    }
  }

  const bridges: BridgePerson[] = [...bridgeMap.values()]
    .filter((b) => b.singersByNorm.size >= 2)
    .map((b) => ({
      id: b.id,
      name: b.name,
      roles: [...b.roles],
      singerCount: b.singersByNorm.size,
      singers: [...b.singersByNorm.values()],
      keptSongs: b.keptSongs,
    }))
    .sort((a, b) => b.singerCount - a.singerCount || b.keptSongs - a.keptSongs || a.name.localeCompare(b.name))
    .slice(0, limit);

  // 묶음 수: 담은 곡 노드와 크레딧 인물 노드의 양방향 연결 그래프에서 곡이 속한 연결 덩어리 개수
  let componentCount = 0;
  if (keptSongs.length > 0) {
    const adj = new Map<string, Set<string>>();
    const link = (u: string, v: string) => {
      if (!adj.has(u)) adj.set(u, new Set());
      if (!adj.has(v)) adj.set(v, new Set());
      adj.get(u)!.add(v);
      adj.get(v)!.add(u);
    };
    for (const s of keptSongs) {
      const su = `s:${s.id}`;
      if (!adj.has(su)) adj.set(su, new Set());
      for (const m of s.makers) link(su, `p:${safeDocId(m.id)}`);
      for (const sg of s.singers ?? []) link(su, `p:${safeDocId(sg.id)}`);
    }
    const visited = new Set<string>();
    for (const s of keptSongs) {
      const start = `s:${s.id}`;
      if (visited.has(start)) continue;
      componentCount++;
      const q = [start];
      visited.add(start);
      while (q.length) {
        const cur = q.shift()!;
        for (const nxt of adj.get(cur) ?? []) {
          if (!visited.has(nxt)) {
            visited.add(nxt);
            q.push(nxt);
          }
        }
      }
    }
  }

  return { topDegree, bridges, componentCount };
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
