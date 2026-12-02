import {
  GoogleAuthProvider,
  getRedirectResult,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type User,
} from "firebase/auth";
import {
  arrayUnion,
  collection,
  doc,
  getDoc,
  getDocs,
  increment,
  writeBatch,
} from "firebase/firestore";
import type { PathStep } from "../deck";
import { getFirebaseAuth, getFirebaseDb } from "../firebase";
import {
  emptyProfileState,
  makeMergeId,
  mergeProfileStates,
  recomputeDerived,
  recordKeepSong,
  recordPersonAction,
  recordPlaySong,
  recordSessionPath,
  recordSkipSong,
  recordSongEnrich,
  recordStartSession,
  safeDocId,
} from "./aggregate";
import type {
  ProfilePersonDoc,
  ProfileSessionDoc,
  ProfileSongDoc,
  ProfileSongInput,
  ProfileState,
  ProfileUserDoc,
} from "./types";

const ANON_STORAGE_KEY = "dig:profile:anon:v1";
const USER_CACHE_PREFIX = "dig:profile:user:v1:";
const USER_UNSYNCED_PREFIX = "dig:profile:unsynced:v1:";
const MERGED_KEY_PREFIX = "dig:profile:merged:";
/** 묶어 쓰기 간격 (30초) */
export const FLUSH_INTERVAL_MS = 30_000;
const MAX_BATCH_OPS = 400;

export interface AuthUser {
  uid: string;
  name: string | null;
  photo: string | null;
  email: string | null;
}

export interface ProfileSnapshot {
  authReady: boolean;
  loadingRemote: boolean;
  user: AuthUser | null;
  state: ProfileState;
}

interface SongDelta {
  doc: ProfileSongDoc;
  dPlayMs: number;
  dPlays: number;
  dSkips: number;
}

interface PersonDelta {
  id: string;
  name: string;
  roles: Set<string>;
  dKeptSongs: number;
  dPlayMs: number;
  dFocus: number;
  dFocusMs: number;
  dDigs: number;
  lastAt: number;
}

interface PendingBatch {
  userTouch: boolean;
  isNewUserDoc: boolean;
  dSongsSeen: number;
  dKept: number;
  dPlayMs: number;
  dSessions: number;
  songs: Map<string, SongDelta>;
  people: Map<string, PersonDelta>;
  sessions: Set<string>;
}

function emptyPending(): PendingBatch {
  return {
    userTouch: false,
    isNewUserDoc: false,
    dSongsSeen: 0,
    dKept: 0,
    dPlayMs: 0,
    dSessions: 0,
    songs: new Map(),
    people: new Map(),
    sessions: new Set(),
  };
}

function loadAnonState(): ProfileState {
  if (typeof window === "undefined") return emptyProfileState("ssr", 0);
  try {
    const raw = localStorage.getItem(ANON_STORAGE_KEY);
    if (!raw) return emptyProfileState();
    const parsed = JSON.parse(raw) as Partial<ProfileState>;
    if (!parsed || typeof parsed !== "object") return emptyProfileState();
    return recomputeDerived({
      mergeId: typeof parsed.mergeId === "string" && parsed.mergeId ? parsed.mergeId : makeMergeId(),
      createdAt: typeof parsed.createdAt === "number" ? parsed.createdAt : Date.now(),
      lastSeenAt: typeof parsed.lastSeenAt === "number" ? parsed.lastSeenAt : Date.now(),
      totals: parsed.totals ?? { songsSeen: 0, kept: 0, playMs: 0, sessions: 0 },
      songs: parsed.songs ?? {},
      people: parsed.people ?? {},
      sessions: parsed.sessions ?? {},
      mergedIds: parsed.mergedIds ?? [],
    });
  } catch {
    return emptyProfileState();
  }
}

function saveAnonState(s: ProfileState) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(ANON_STORAGE_KEY, JSON.stringify(s));
  } catch {
    /* 저장 한도 초과 등 무시 */
  }
}

function clearAnonState() {
  if (typeof window === "undefined") return;
  try {
    localStorage.removeItem(ANON_STORAGE_KEY);
  } catch {
    /* 무시 */
  }
}

function loadUserCache(uid: string): ProfileState | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(`${USER_CACHE_PREFIX}${uid}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ProfileState>;
    if (!parsed || typeof parsed !== "object") return null;
    return recomputeDerived({
      mergeId: typeof parsed.mergeId === "string" && parsed.mergeId ? parsed.mergeId : `c_${uid}`,
      createdAt: typeof parsed.createdAt === "number" ? parsed.createdAt : Date.now(),
      lastSeenAt: typeof parsed.lastSeenAt === "number" ? parsed.lastSeenAt : Date.now(),
      totals: parsed.totals ?? { songsSeen: 0, kept: 0, playMs: 0, sessions: 0 },
      songs: parsed.songs ?? {},
      people: parsed.people ?? {},
      sessions: parsed.sessions ?? {},
      mergedIds: parsed.mergedIds ?? [],
    });
  } catch {
    return null;
  }
}

function saveUserCache(uid: string, s: ProfileState, unsynced?: boolean) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(`${USER_CACHE_PREFIX}${uid}`, JSON.stringify(s));
    if (unsynced === true) localStorage.setItem(`${USER_UNSYNCED_PREFIX}${uid}`, "1");
    else if (unsynced === false) localStorage.removeItem(`${USER_UNSYNCED_PREFIX}${uid}`);
  } catch {
    /* 무시 */
  }
}

function clearUserCache(uid: string) {
  if (typeof window === "undefined") return;
  try {
    localStorage.removeItem(`${USER_CACHE_PREFIX}${uid}`);
    localStorage.removeItem(`${USER_UNSYNCED_PREFIX}${uid}`);
  } catch {
    /* 무시 */
  }
}

let initialized = false;
let authReady = false;
let loadingRemote = false;
let currentUser: AuthUser | null = null;
let state: ProfileState = emptyProfileState("init", 0);
let pending: PendingBatch = emptyPending();
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let flushing: Promise<void> | null = null;
let currentSessionId: string | null = null;
let activeFocus: { personId: string; name: string; startedAt: number } | null = null;

const listeners = new Set<(snap: ProfileSnapshot) => void>();

function snapshot(): ProfileSnapshot {
  return {
    authReady,
    loadingRemote,
    user: currentUser,
    state,
  };
}

function emit() {
  const s = snapshot();
  listeners.forEach((fn) => fn(s));
}

function scheduleFlush() {
  if (typeof window === "undefined" || !currentUser || flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flushProfileBatch();
  }, FLUSH_INTERVAL_MS);
}

function hasPendingWork(p: PendingBatch): boolean {
  return (
    p.userTouch ||
    p.dSongsSeen !== 0 ||
    p.dKept !== 0 ||
    p.dPlayMs !== 0 ||
    p.dSessions !== 0 ||
    p.songs.size > 0 ||
    p.people.size > 0 ||
    p.sessions.size > 0
  );
}

/** 변경 전·후 ProfileState 차이를 Firestore increment 묶음 대기열에 누적 */
function recordStateDiff(before: ProfileState, after: ProfileState, touchedSongId?: string, touchedSessionId?: string | null) {
  pending.userTouch = true;
  pending.dSongsSeen += after.totals.songsSeen - before.totals.songsSeen;
  pending.dKept += after.totals.kept - before.totals.kept;
  pending.dPlayMs += after.totals.playMs - before.totals.playMs;
  pending.dSessions += after.totals.sessions - before.totals.sessions;

  if (touchedSongId) {
    const sid = safeDocId(touchedSongId);
    const nextSong = after.songs[sid];
    const prevSong = before.songs[sid];
    if (nextSong) {
      const cur = pending.songs.get(sid);
      pending.songs.set(sid, {
        doc: nextSong,
        dPlayMs: (cur?.dPlayMs ?? 0) + (nextSong.playMs - (prevSong?.playMs ?? 0)),
        dPlays: (cur?.dPlays ?? 0) + (nextSong.plays - (prevSong?.plays ?? 0)),
        dSkips: (cur?.dSkips ?? 0) + (nextSong.skips - (prevSong?.skips ?? 0)),
      });
    }
  }

  for (const [pid, nextP] of Object.entries(after.people)) {
    const prevP = before.people[pid];
    const dKeptSongs = nextP.keptSongs - (prevP?.keptSongs ?? 0);
    const dPlayMs = nextP.playMs - (prevP?.playMs ?? 0);
    const dFocus = nextP.focus - (prevP?.focus ?? 0);
    const dFocusMs = (nextP.focusMs ?? 0) - (prevP?.focusMs ?? 0);
    const dDigs = nextP.digs - (prevP?.digs ?? 0);
    const newRoles = nextP.roles.filter((r) => !(prevP?.roles ?? []).includes(r));
    if (!prevP || dKeptSongs !== 0 || dPlayMs !== 0 || dFocus !== 0 || dFocusMs !== 0 || dDigs !== 0 || newRoles.length > 0) {
      const cur = pending.people.get(pid);
      const roles = cur?.roles ?? new Set<string>();
      nextP.roles.forEach((r) => roles.add(r));
      pending.people.set(pid, {
        id: pid,
        name: nextP.name || cur?.name || "",
        roles,
        dKeptSongs: (cur?.dKeptSongs ?? 0) + dKeptSongs,
        dPlayMs: (cur?.dPlayMs ?? 0) + dPlayMs,
        dFocus: (cur?.dFocus ?? 0) + dFocus,
        dFocusMs: (cur?.dFocusMs ?? 0) + dFocusMs,
        dDigs: (cur?.dDigs ?? 0) + dDigs,
        lastAt: Math.max(cur?.lastAt ?? 0, nextP.lastAt),
      });
    }
  }

  if (touchedSessionId && after.sessions[touchedSessionId]) {
    pending.sessions.add(touchedSessionId);
  }
  scheduleFlush();
}

function applyMutation(
  mutator: (prev: ProfileState) => ProfileState,
  opts: { songId?: string; sessionId?: string | null } = {},
) {
  initProfileClient();
  const before = state;
  const after = mutator(before);
  if (after === before) return;
  state = after;
  if (currentUser) {
    saveUserCache(currentUser.uid, after, true);
    recordStateDiff(before, after, opts.songId, opts.sessionId);
  } else {
    saveAnonState(after);
  }
  emit();
}

/** 대기 중인 쓰기를 즉시 Firestore writeBatch + increment로 반영 */
export async function flushProfileBatch(): Promise<void> {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (flushing) await flushing;
  const user = currentUser;
  const db = getFirebaseDb();
  if (!user || !db || !hasPendingWork(pending)) return;

  const snapPending = pending;
  pending = emptyPending();

  const run = (async () => {
    try {
      type Op = (batch: ReturnType<typeof writeBatch>) => void;
      const ops: Op[] = [];
      const now = Date.now();

      ops.push((b) => {
        const userRef = doc(db, "users", user.uid);
        b.set(
          userRef,
          {
            name: user.name,
            photo: user.photo,
            ...(snapPending.isNewUserDoc ? { createdAt: state.createdAt || now } : {}),
            lastSeenAt: Math.max(state.lastSeenAt, now),
            totals: {
              songsSeen: increment(snapPending.dSongsSeen),
              kept: increment(snapPending.dKept),
              playMs: increment(snapPending.dPlayMs),
              sessions: increment(snapPending.dSessions),
            },
          },
          { merge: true },
        );
      });

      for (const [sid, sd] of snapPending.songs) {
        ops.push((b) => {
          const sRef = doc(db, "users", user.uid, "songs", sid);
          b.set(
            sRef,
            {
              title: sd.doc.title,
              artist: sd.doc.artist,
              cover: sd.doc.cover,
              isrc: sd.doc.isrc,
              makers: sd.doc.makers,
              singers: sd.doc.singers ?? [],
              kept: sd.doc.kept,
              keptAt: sd.doc.keptAt,
              playMs: increment(sd.dPlayMs),
              plays: increment(sd.dPlays),
              skips: increment(sd.dSkips),
              lastAt: sd.doc.lastAt,
            },
            { merge: true },
          );
        });
      }

      for (const [pid, pd] of snapPending.people) {
        ops.push((b) => {
          const pRef = doc(db, "users", user.uid, "people", pid);
          b.set(
            pRef,
            {
              name: pd.name,
              roles: arrayUnion(...pd.roles),
              keptSongs: increment(pd.dKeptSongs),
              playMs: increment(pd.dPlayMs),
              focus: increment(pd.dFocus),
              focusMs: increment(pd.dFocusMs),
              digs: increment(pd.dDigs),
              lastAt: pd.lastAt,
            },
            { merge: true },
          );
        });
      }

      for (const sesId of snapPending.sessions) {
        const ses = state.sessions[sesId];
        if (!ses) continue;
        ops.push((b) => {
          const sesRef = doc(db, "users", user.uid, "sessions", sesId);
          b.set(
            sesRef,
            {
              startSong: ses.startSong,
              path: ses.path,
              cards: ses.cards,
              kept: ses.kept,
              playMs: ses.playMs,
              startedAt: ses.startedAt,
              endedAt: ses.endedAt,
            },
            { merge: true },
          );
        });
      }

      for (let i = 0; i < ops.length; i += MAX_BATCH_OPS) {
        const batch = writeBatch(db);
        for (const op of ops.slice(i, i + MAX_BATCH_OPS)) op(batch);
        await batch.commit();
      }
      saveUserCache(user.uid, state, false);
    } catch (e) {
      console.warn("[profile] batch flush failed, will retry", e);
      saveUserCache(user.uid, state, true);
      // 실패 시 다음 주기에 다시 시도할 수 있도록 되돌림
      pending.userTouch = pending.userTouch || snapPending.userTouch;
      pending.isNewUserDoc = pending.isNewUserDoc || snapPending.isNewUserDoc;
      pending.dSongsSeen += snapPending.dSongsSeen;
      pending.dKept += snapPending.dKept;
      pending.dPlayMs += snapPending.dPlayMs;
      pending.dSessions += snapPending.dSessions;
      for (const [sid, sd] of snapPending.songs) {
        const cur = pending.songs.get(sid);
        pending.songs.set(sid, {
          doc: cur?.doc ?? sd.doc,
          dPlayMs: (cur?.dPlayMs ?? 0) + sd.dPlayMs,
          dPlays: (cur?.dPlays ?? 0) + sd.dPlays,
          dSkips: (cur?.dSkips ?? 0) + sd.dSkips,
        });
      }
      for (const [pid, pd] of snapPending.people) {
        const cur = pending.people.get(pid);
        const roles = cur?.roles ?? new Set<string>();
        pd.roles.forEach((r) => roles.add(r));
        pending.people.set(pid, {
          id: pid,
          name: cur?.name || pd.name,
          roles,
          dKeptSongs: (cur?.dKeptSongs ?? 0) + pd.dKeptSongs,
          dPlayMs: (cur?.dPlayMs ?? 0) + pd.dPlayMs,
          dFocus: (cur?.dFocus ?? 0) + pd.dFocus,
          dFocusMs: (cur?.dFocusMs ?? 0) + pd.dFocusMs,
          dDigs: (cur?.dDigs ?? 0) + pd.dDigs,
          lastAt: Math.max(cur?.lastAt ?? 0, pd.lastAt),
        });
      }
      snapPending.sessions.forEach((s) => pending.sessions.add(s));
      scheduleFlush();
    }
  })();

  flushing = run;
  await run;
  flushing = null;
}

async function loadRemoteProfile(uid: string): Promise<{ remote: ProfileState; exists: boolean }> {
  const db = getFirebaseDb();
  if (!db) return { remote: emptyProfileState(`u_${uid}`), exists: false };

  const [userSnap, songsSnap, peopleSnap, sessionsSnap] = await Promise.all([
    getDoc(doc(db, "users", uid)),
    getDocs(collection(db, "users", uid, "songs")),
    getDocs(collection(db, "users", uid, "people")),
    getDocs(collection(db, "users", uid, "sessions")),
  ]);

  const uData = userSnap.exists() ? (userSnap.data() as Partial<ProfileUserDoc>) : undefined;
  const songs: Record<string, ProfileSongDoc> = {};
  songsSnap.forEach((d) => {
    const v = d.data() as Partial<ProfileSongDoc>;
    songs[d.id] = {
      id: d.id,
      title: v.title ?? "",
      artist: v.artist ?? "",
      cover: v.cover ?? null,
      isrc: v.isrc ?? null,
      makers: Array.isArray(v.makers) ? v.makers : [],
      singers: Array.isArray(v.singers) ? v.singers : [],
      kept: !!v.kept,
      keptAt: typeof v.keptAt === "number" ? v.keptAt : null,
      playMs: Number(v.playMs ?? 0),
      plays: Number(v.plays ?? 0),
      skips: Number(v.skips ?? 0),
      lastAt: Number(v.lastAt ?? 0),
    };
  });

  const people: Record<string, ProfilePersonDoc> = {};
  peopleSnap.forEach((d) => {
    const v = d.data() as Partial<ProfilePersonDoc>;
    people[d.id] = {
      id: d.id,
      name: v.name ?? "",
      roles: Array.isArray(v.roles) ? v.roles : [],
      keptSongs: Number(v.keptSongs ?? 0),
      playMs: Number(v.playMs ?? 0),
      focus: Number(v.focus ?? 0),
      focusMs: Number(v.focusMs ?? 0),
      digs: Number(v.digs ?? 0),
      lastAt: Number(v.lastAt ?? 0),
    };
  });

  const sessions: Record<string, ProfileSessionDoc> = {};
  sessionsSnap.forEach((d) => {
    const v = d.data() as Partial<ProfileSessionDoc>;
    if (!v.startSong) return;
    sessions[d.id] = {
      id: d.id,
      startSong: v.startSong,
      path: Array.isArray(v.path) ? v.path : [],
      cards: Number(v.cards ?? 0),
      kept: Number(v.kept ?? 0),
      playMs: Number(v.playMs ?? 0),
      startedAt: Number(v.startedAt ?? 0),
      endedAt: Number(v.endedAt ?? 0),
    };
  });

  const now = Date.now();
  return {
    exists: userSnap.exists(),
    remote: recomputeDerived({
      mergeId: `u_${uid}`,
      createdAt: typeof uData?.createdAt === "number" ? uData.createdAt : now,
      lastSeenAt: typeof uData?.lastSeenAt === "number" ? uData.lastSeenAt : now,
      totals: uData?.totals ?? { songsSeen: 0, kept: 0, playMs: 0, sessions: 0 },
      songs,
      people,
      sessions,
      mergedIds: Array.isArray(uData?.mergedIds) ? uData.mergedIds : [],
    }),
  };
}

/** 합쳐진 전체 상태를 1회 Firestore에 일괄 기록 (로그인 직후 로컬 데이터 병합 시) */
async function writeMergedStateToFirestore(user: AuthUser, merged: ProfileState): Promise<void> {
  const db = getFirebaseDb();
  if (!db) return;
  type Op = (b: ReturnType<typeof writeBatch>) => void;
  const ops: Op[] = [];
  const now = Date.now();

  ops.push((b) => {
    b.set(
      doc(db, "users", user.uid),
      {
        name: user.name,
        photo: user.photo,
        createdAt: merged.createdAt || now,
        lastSeenAt: Math.max(merged.lastSeenAt, now),
        totals: merged.totals,
        mergedIds: merged.mergedIds ?? [],
      },
      { merge: true },
    );
  });

  for (const [sid, s] of Object.entries(merged.songs)) {
    ops.push((b) => {
      b.set(doc(db, "users", user.uid, "songs", sid), {
        title: s.title,
        artist: s.artist,
        cover: s.cover,
        isrc: s.isrc,
        makers: s.makers,
        singers: s.singers ?? [],
        kept: s.kept,
        keptAt: s.keptAt,
        playMs: s.playMs,
        plays: s.plays,
        skips: s.skips,
        lastAt: s.lastAt,
      });
    });
  }

  for (const [pid, p] of Object.entries(merged.people)) {
    ops.push((b) => {
      b.set(doc(db, "users", user.uid, "people", pid), {
        name: p.name,
        roles: p.roles,
        keptSongs: p.keptSongs,
        playMs: p.playMs,
        focus: p.focus,
        focusMs: p.focusMs ?? 0,
        digs: p.digs,
        lastAt: p.lastAt,
      });
    });
  }

  for (const [sesId, ses] of Object.entries(merged.sessions)) {
    ops.push((b) => {
      b.set(doc(db, "users", user.uid, "sessions", sesId), {
        startSong: ses.startSong,
        path: ses.path,
        cards: ses.cards,
        kept: ses.kept,
        playMs: ses.playMs,
        startedAt: ses.startedAt,
        endedAt: ses.endedAt,
      });
    });
  }

  for (let i = 0; i < ops.length; i += MAX_BATCH_OPS) {
    const batch = writeBatch(db);
    for (const op of ops.slice(i, i + MAX_BATCH_OPS)) op(batch);
    await batch.commit();
  }
}

async function handleUserSignedIn(fbUser: User) {
  const user: AuthUser = {
    uid: fbUser.uid,
    name: fbUser.displayName ?? null,
    photo: fbUser.photoURL ?? null,
    email: fbUser.email ?? null,
  };
  currentUser = user;
  loadingRemote = true;
  pending = emptyPending();
  emit();

  const anon = loadAnonState();
  const cachedUser = loadUserCache(user.uid);
  const hadUnsynced =
    typeof window !== "undefined" && localStorage.getItem(`${USER_UNSYNCED_PREFIX}${user.uid}`) === "1";

  try {
    const localMergedFlag = typeof window !== "undefined" ? localStorage.getItem(`${MERGED_KEY_PREFIX}${user.uid}`) : null;
    const { remote, exists } = await loadRemoteProfile(user.uid);
    if (currentUser?.uid !== user.uid) return;

    let base = remote;
    if (cachedUser && hadUnsynced) {
      base = mergeProfileStates(base, { ...cachedUser, mergeId: `unsynced_${Date.now()}` }).state;
    }

    const alreadyMergedLocal = !!anon.mergeId && localMergedFlag === anon.mergeId;
    const hadAnon =
      Object.keys(anon.songs).length > 0 ||
      Object.keys(anon.people).length > 0 ||
      Object.keys(anon.sessions).length > 0;

    if (!alreadyMergedLocal && hadAnon) {
      const { state: merged, skippedDuplicate } = mergeProfileStates(base, anon);
      state = merged;
      if (!skippedDuplicate || hadUnsynced) {
        await writeMergedStateToFirestore(user, merged);
      }
      if (typeof window !== "undefined") {
        try {
          localStorage.setItem(`${MERGED_KEY_PREFIX}${user.uid}`, anon.mergeId);
        } catch {
          /* 무시 */
        }
        clearAnonState();
      }
      saveUserCache(user.uid, state, false);
    } else {
      state = base;
      if (hadUnsynced) {
        await writeMergedStateToFirestore(user, state);
      } else if (!exists) {
        pending.isNewUserDoc = true;
        pending.userTouch = true;
        scheduleFlush();
      }
      if (alreadyMergedLocal) clearAnonState();
      saveUserCache(user.uid, state, false);
    }
  } catch (e) {
    console.warn("[profile] remote profile unavailable, using local cache until Firestore is accessible", e);
    if (currentUser?.uid === user.uid) {
      const fallbackBase = cachedUser ?? emptyProfileState(`u_${user.uid}`);
      const mergedFallback = mergeProfileStates(fallbackBase, anon).state;
      state = mergedFallback;
      saveUserCache(user.uid, state, true);
    }
  } finally {
    if (currentUser?.uid === user.uid) {
      loadingRemote = false;
      emit();
    }
  }
}

export function initProfileClient() {
  if (initialized || typeof window === "undefined") return;
  initialized = true;
  state = loadAnonState();

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      finishActiveFocus();
      void flushProfileBatch();
    }
  });
  window.addEventListener("pagehide", () => {
    finishActiveFocus();
    void flushProfileBatch();
  });

  const auth = getFirebaseAuth();
  if (!auth) {
    authReady = true;
    emit();
    return;
  }

  getRedirectResult(auth).catch(() => undefined);
  onAuthStateChanged(auth, (fbUser) => {
    authReady = true;
    if (fbUser) {
      void handleUserSignedIn(fbUser);
    } else {
      currentUser = null;
      loadingRemote = false;
      pending = emptyPending();
      state = loadAnonState();
      emit();
    }
  });
}

export function subscribeProfile(fn: (snap: ProfileSnapshot) => void): () => void {
  initProfileClient();
  listeners.add(fn);
  fn(snapshot());
  return () => {
    listeners.delete(fn);
  };
}

export async function signInWithGoogle(): Promise<void> {
  initProfileClient();
  const auth = getFirebaseAuth();
  if (!auth) return;
  const provider = new GoogleAuthProvider();
  try {
    await signInWithPopup(auth, provider);
  } catch (e) {
    const code = (e as { code?: string })?.code ?? "";
    if (
      code === "auth/popup-blocked" ||
      code === "auth/operation-not-supported-in-this-environment"
    ) {
      await signInWithRedirect(auth, provider);
      return;
    }
    if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") return;
    throw e;
  }
}

export async function signOutUser(): Promise<void> {
  finishActiveFocus();
  await flushProfileBatch();
  const auth = getFirebaseAuth();
  if (auth) await signOut(auth);
}

/** users/{uid} 및 하위 컬렉션(songs, people, sessions) 전부 삭제 */
export async function deleteAllUserData(): Promise<void> {
  const user = currentUser;
  const db = getFirebaseDb();
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  pending = emptyPending();
  clearAnonState();
  if (user) clearUserCache(user.uid);

  if (user && db) {
    try {
      const [songsSnap, peopleSnap, sessionsSnap] = await Promise.all([
        getDocs(collection(db, "users", user.uid, "songs")),
        getDocs(collection(db, "users", user.uid, "people")),
        getDocs(collection(db, "users", user.uid, "sessions")),
      ]);
      const refs = [
        ...songsSnap.docs.map((d) => d.ref),
        ...peopleSnap.docs.map((d) => d.ref),
        ...sessionsSnap.docs.map((d) => d.ref),
        doc(db, "users", user.uid),
      ];
      for (let i = 0; i < refs.length; i += MAX_BATCH_OPS) {
        const batch = writeBatch(db);
        for (const r of refs.slice(i, i + MAX_BATCH_OPS)) batch.delete(r);
        await batch.commit();
      }
    } catch (e) {
      console.warn("[profile] remote delete skipped/failed", e);
    }
  }

  currentSessionId = null;
  activeFocus = null;
  state = emptyProfileState(user ? `u_${user.uid}` : makeMergeId());
  emit();
}

/* ───────────── 이벤트 수집 호출 ───────────── */

function finishActiveFocus() {
  if (!activeFocus) return;
  const { personId, name, startedAt } = activeFocus;
  activeFocus = null;
  const elapsed = Math.max(0, Date.now() - startedAt);
  if (elapsed >= 500) {
    applyMutation((s) => recordPersonAction(s, { id: personId, name }, { addFocusMs: elapsed }));
  }
}

export const profileTracker = {
  startSession(song: ProfileSongInput, path: PathStep[]) {
    finishActiveFocus();
    const sid = `ses_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    currentSessionId = sid;
    applyMutation((s) => recordStartSession(s, { sessionId: sid, song, path }), {
      songId: song.id,
      sessionId: sid,
    });
  },

  enrichSong(song: ProfileSongInput) {
    applyMutation((s) => recordSongEnrich(s, song), { songId: song.id });
  },

  keep(song: ProfileSongInput, path?: PathStep[]) {
    applyMutation((s) => recordKeepSong(s, song, { sessionId: currentSessionId, path }), {
      songId: song.id,
      sessionId: currentSessionId,
    });
  },

  skip(song: ProfileSongInput, path?: PathStep[]) {
    applyMutation((s) => recordSkipSong(s, song, { sessionId: currentSessionId, path }), {
      songId: song.id,
      sessionId: currentSessionId,
    });
  },

  playAudio(song: ProfileSongInput, playMs: number, countPlay: boolean) {
    applyMutation((s) => recordPlaySong(s, song, { playMs, countPlay, sessionId: currentSessionId }), {
      songId: song.id,
      sessionId: currentSessionId,
    });
  },

  openWidget(song: ProfileSongInput) {
    applyMutation((s) => recordPlaySong(s, song, { playMs: 0, countPlay: true, sessionId: currentSessionId }), {
      songId: song.id,
      sessionId: currentSessionId,
    });
  },

  setFocus(person: { id: string; name: string; roles?: string[] } | null) {
    if (activeFocus?.personId === (person?.id ?? null)) return;
    finishActiveFocus();
    if (person) {
      activeFocus = { personId: person.id, name: person.name, startedAt: Date.now() };
      applyMutation((s) => recordPersonAction(s, person, { addFocus: 1 }));
    }
  },

  dig(person: { id: string; name: string; roles?: string[] }) {
    applyMutation((s) => recordPersonAction(s, person, { addDigs: 1 }));
  },

  updatePath(path: PathStep[]) {
    if (!currentSessionId || !path.length) return;
    const sid = currentSessionId;
    applyMutation((s) => recordSessionPath(s, { sessionId: sid, path }), { sessionId: sid });
  },
};
