import { getFeatures, normTempo, similarity, type AudioFeatures } from "./audio";
import { AbortedError } from "./cache";
import { isBackingTrack, isMedleyTitle, isNonSong, isUnreleased, isVersionRecording } from "./filters";
import {
  findIsrcFallback,
  findRecordingByIsrc,
  getArtistAliases,
  getArtistCredits,
  getEnglishAliases,
  getRecording,
  getRecordingLite,
  isCoreRole,
  lookupRecordings,
  nonSongInput,
  normalizeTitle,
  resolveWorkToRecording,
  type ArtistLite,
  type BatchRecording,
  type PersonCredit,
  type PersonItem,
} from "./mb/api";
import { MbError } from "./mb/client";
import { loadNote } from "./note";
import { findMedia, youtubeId, type MediaResult, type PreviewResult } from "./preview";
import {
  geniusCredits,
  ProxyError,
  spotifyArtistTracks,
  type GeniusCredits,
  type GeniusPerson,
  type SpotifyTrack,
} from "./proxy";
import { linkedNow, linkGeniusPerson, transientFail } from "./geniusLink";
import { roleRank } from "./credits";
import { dedupeSpotifyTracks } from "./startSearch";
import { getIdxPerson, getIdxWork, IDX_ROLES, isSpecialPurpose, type IdxRep } from "./idx";

/* ───────────── 상수 ───────────── */

export const DECK = {
  /** 화면에 보일 카드 대기열 최소 장수 */
  QUEUE_MIN: 3,
  /** 대기열 뒤에 선택용으로 더 모아 둘 후보 수 */
  POOL_EXTRA: 3,
  /** 대기 중인 후보를 최대 몇 개까지 쌓을지 */
  POOL_MAX: 12,
  /** 비중이 큰 새 인물 후보를 모을 때는 이만큼까지 더 쌓는다 */
  POOL_HARD_MAX: 24,
  /**
   * 아직 후보가 없는 인물들의 비중 합이 전체의 이 비율 이상이면,
   * 카드가 1장 이상 남아 있는 동안 그 인물 후보를 기다렸다가 채운다 (담은 방향이 바로 느껴지도록)
   */
  WAIT_SHARE: 0.4,
  /** 미리듣기 주소를 미리 받아 둘 앞쪽 카드 수 (모바일에서 스와이프 중 바로 재생하기 위함) */
  PREFETCH: 2,
  /** 한 곡의 크레딧에서 데려올 최대 인물 수 */
  MAX_PEOPLE: 6,
  /** 시작 곡 크레딧 0명: 다음 카드를 채우기 전에 Genius 연결을 기다리는 최대 시간 */
  GENIUS_WAIT_MS: 6000,
  /** 시작 곡 크레딧 0명: 먼저 연결할 작곡·편곡 인원 */
  GENIUS_FIRST: 2,
  /** MusicBrainz 503으로 실패한 연결을 다시 시도하기까지 (1회) */
  GENIUS_RETRY_MS: 30000,
  /** 503·429·네트워크 오류로 실패한 인물 조회를 다시 시도하기까지 (1회) */
  PERSON_RETRY_MS: 30000,
  /** 가수 축: MusicBrainz 후보가 이 수 미만이면 Spotify 검색으로 보충 */
  SINGER_MIN_CANDIDATES: 3,
  /** 한 회차에 비중 비례로 뽑을 인물 수 */
  ROUND_PEOPLE: 3,
  /** 한 회차에 새로 읽을 인물 크레딧 수 (평소 / 새로 합류한 인물을 서둘러 읽을 때) */
  CREDITS_PER_ROUND: 1,
  CREDITS_PER_ROUND_RUSH: 2,
  /** 한 번에 인물 1명당 조회할 후보 수 */
  ROUND_PER_PERSON: 2,
  /** 인물 1명당 후보 대기열 길이 (같은 역할 곡 + 나머지) */
  PERSON_QUEUE_SAME_ROLE: 24,
  PERSON_QUEUE_OTHER: 12,
  /** 같은 가수는 연속 N장 안에 1곡까지 */
  ARTIST_WINDOW: 5,
  /** N장마다 1장은 '같은 사람, 다른 분위기' 카드 */
  CONTRAST_EVERY: 3,
  /** 이미 본 곡 기억 개수 */
  SEEN_MAX: 3000,
} as const;

/** 사람별 비중 */
export const WEIGHT = {
  /** 시작 곡 크레딧 인물 */
  ORIGIN: 1.0,
  /** 담은 곡의 크레딧 인물에 더하는 값 (새 인물은 이 값으로 합류) */
  KEEP: 1.0,
  /** 가수 축 인물의 시작 비중 (핵심 크레딧이 하나도 없는 곡에서만 쓴다) */
  PERFORMER: 0.5,
  /** 넘긴 카드를 데려온 인물에서 빼는 값 */
  SKIP: 0.3,
  /** 비중 최솟값 (0이 되어 영영 안 나오는 일을 막음) */
  MIN: 0.2,
  /** 집중 중인 인물의 비중 배수 */
  FOCUS: 8,
  /** 카드가 넘어갈 때마다 나중에 합류한 사람 비중에 곱하는 값 (시작 곡 인물·집중 중인 사람·'계속' 누른 사람은 제외) */
  DECAY: 0.7,
  /** 비중이 이 값(기본값 ORIGIN 기준) 아래로 떨어지면 따라가는 사람 목록에서 뺀다 */
  DROP_BELOW: 0.25,
  /** 감쇠로 빼더라도 비중이 큰 사람 이만큼은 남긴다 (모두 빠져 카드가 끊기는 것을 막음) */
  KEEP_AT_LEAST: 1,
} as const;

/** 가수 축 역할 이름. 핵심 크레딧(작곡·작사·편곡·프로듀서)이 0명인 곡에서만 쓴다 */
export const PERFORMER_ROLE = "노래";

export const SOUND = {
  /** energy·valence·danceability·acousticness 차이 기준 (표본 에너지 중앙 차이 0.30의 절반 수준) */
  DIFF: 0.15,
  /** tempo(60~180 BPM → 0~1 정규화) 차이 기준 (0.15 = 18 BPM) */
  TEMPO_DIFF: 0.15,
  MAX_PHRASES: 2,
  /**
   * 5차원 유클리드 거리 ÷ √5 분포(실제 220곡 · 무작위 2,000쌍, seed 20261203) 기반 경계 (docs/sound.md):
   * - 하위 20% 거리 p20 = 0.2342 → 거리 <= 0.23 (유사도 >= 0.77) "매우 비슷"
   * - 하위 50% 거리 p50 = 0.3526 → 거리 <= 0.35 (유사도 >= 0.65) "비슷"
   * - 그 위(거리 > 0.35, 유사도 < 0.65) "다른 분위기"
   */
  DIST_VERY: 0.23,
  DIST_SIMILAR: 0.35,
  SIM_VERY: 0.77,
  SIM_SIMILAR: 0.65,
  /** 방향 판정 기준: 더 신나게(energy +0.08 이상), 더 잔잔하게(energy -0.08 이상 또는 acousticness +0.10 이상) */
  MODE_ENERGY: 0.08,
  MODE_CALM_ACOUSTIC: 0.1,
} as const;

/** 소리 방향: 대기열 정렬 기준만 바꾼다 */
export type SoundMode = "similar" | "energetic" | "calm" | "new";
export const SOUND_MODES: Array<{ id: SoundMode; label: string }> = [
  { id: "similar", label: "비슷한 분위기" },
  { id: "energetic", label: "더 신나게" },
  { id: "calm", label: "더 잔잔하게" },
  { id: "new", label: "다른 분위기" },
];

const EPS = 1e-9;

/** 이 곡이 선택한 소리 방향에 맞는지 (알림의 곡 수 계산용) */
export function modeMatch(mode: SoundMode, base: AudioFeatures, f: AudioFeatures): boolean {
  switch (mode) {
    case "energetic":
      return f.energy - base.energy >= SOUND.MODE_ENERGY - EPS;
    case "calm":
      return (
        base.energy - f.energy >= SOUND.MODE_ENERGY - EPS ||
        f.acousticness - base.acousticness >= SOUND.MODE_CALM_ACOUSTIC - EPS
      );
    case "new":
      return similarity(base, f) < SOUND.SIM_SIMILAR - EPS;
    default:
      return similarity(base, f) >= SOUND.SIM_SIMILAR - EPS;
  }
}

/** 받침 있으면 "과", 없으면 "와" */
function josaWaGwa(word: string): string {
  const code = word.charCodeAt(word.length - 1) - 0xac00;
  return code >= 0 && code < 11172 && code % 28 !== 0 ? "과" : "와";
}

/** 방향을 바꾼 직후 알림 문장. n: 지금 후보 중 맞는 곡 수, pending: 소리 정보를 아직 못 받은 후보 수 */
export function modeToast(mode: SoundMode, baseTitle: string | null, n: number, pending: number): string {
  const label = SOUND_MODES.find((m) => m.id === mode)?.label ?? "";
  const head = `다음 곡부터 ${label}`;
  if (!baseTitle) return `${head} · 시작 곡의 소리 정보가 없어 순서만 바꿔요`;
  if (n === 0) return `${head} · 맞는 곡이 아직 없어요${pending > 0 ? ", 소리 정보를 받는 중" : ", 더 찾는 중"}`;
  const what =
    mode === "energetic"
      ? `${baseTitle}보다 에너지 높은 곡`
      : mode === "calm"
        ? `${baseTitle}보다 에너지 낮은 곡`
        : mode === "new"
          ? `${baseTitle}${josaWaGwa(baseTitle)} 분위기가 다른 곡`
          : `${baseTitle}${josaWaGwa(baseTitle)} 비슷한 곡`;
  return `${head} · ${what} ${n}곡`;
}

/* ───────────── 타입 ───────────── */

export interface Via {
  personId: string;
  name: string;
  disambiguation?: string;
  /** 이 인물을 만난 곡에서의 역할 */
  originRole: string;
  /** 이 곡에서의 역할 */
  role: string;
  /** 이 인물을 만난 담은 곡 (시작 곡 인물이면 없음) */
  fromTitle?: string;
}

export interface Origin {
  id: string;
  title: string;
  artist: string;
  artists: ArtistLite[];
  primaryArtist: string;
  releaseGroupId?: string;
  credits: PersonCredit[];
  workIds: string[];
  isrc?: string;
  /** ISRC를 같은 작품의 다른 녹음에서 빌림 */
  isrcBorrowed: boolean;
  /** undefined: 확인 중, null: 없음 */
  features?: AudioFeatures | null;
  /** MusicBrainz 녹음 길이 (ms) */
  lengthMs?: number | null;
  /** MusicBrainz에 연결된 YouTube 영상 ID */
  yt?: string;
  /** artist-credit 표기 이름 (가수 칩) */
  artistNames?: string[];
  /** 이미 알고 있는 커버 주소 (Spotify 카드 시작용) */
  cover?: string;
  /** Spotify 가수 ID 목록 (Spotify 카드 시작용) */
  spotifyArtistIds?: string[];
}

export interface DeckCard {
  id: string;
  title: string;
  artist: string;
  primaryArtist: string;
  isrc?: string;
  releaseGroupId?: string;
  via: Via[];
  /** 선택한 시작 곡 자체 카드 여부 */
  isOrigin?: boolean;
  /** undefined: 확인 중, null: 없음 */
  features?: AudioFeatures | null;
  /** '같은 사람, 다른 분위기' 카드 */
  contrast?: boolean;
  /** undefined: 아직 안 찾음, null: 미리듣기 없음 */
  preview?: PreviewResult | null;
  /** 앨범 커버 주소 (Deezer·iTunes 조회에서 얻음, 미리듣기가 없어도 채워질 수 있음) */
  cover?: string;
  /** 같은 녹음의 ISRC 목록 (이른 발매 순, 미리듣기·커버 조회용. isrc는 그중 대표) */
  isrcs?: string[];
  /** 이 곡이 속한 작품 ID (영문 별칭 조회용) */
  workId?: string;
  /** 이 곡을 만든 사람 (색인 카드: 작품 조각의 크레딧, 이름은 앞쪽 카드가 되면 채움). 없으면 via로 대신 보여 준다 */
  credits?: CardPerson[];
  /** 색인 작품 조각의 크레딧 [인물 ID, 역할 코드] (credits를 채우기 전 원본) */
  idxCredits?: Array<[string, string]>;
  /** MusicBrainz 녹음 길이 (ms). 미리듣기 결과 길이 검사에 쓴다 */
  lengthMs?: number | null;
  /** YouTube 영상 ID (색인 r.yt 또는 MusicBrainz 연결). Deezer·iTunes 미리듣기가 없을 때 임베드 */
  yt?: string;
  /** 가수 칩: artist-credit 표기 이름 (API 카드) */
  artistNames?: string[];
  /** 가수 칩: artist-credit 수 (색인 카드, 2명 이상일 때만) */
  artistCount?: number;
  /** artist-credit 가수 ID (API 카드). 가수 칩을 눌러 그 가수로 팔 때 쓴다 */
  artistIds?: string[];
  /** Spotify 가수 ID (Spotify 카드). 가수 칩을 눌러 그 가수로 팔 때 쓴다 */
  spotifyArtistIds?: string[];
  /** Genius 크레딧 (중계 서버). undefined: 아직 안 받음, null: 중계 서버 실패 */
  genius?: GeniusCredits | null;
}

/** 카드에 보이는 '이 곡을 만든 사람' */
export interface CardPerson {
  personId: string;
  name: string;
  disambiguation?: string;
  /** 화면에 보일 역할 이름 */
  role: string;
  /** 이 사람을 파면 쓰는 역할들 */
  roles: string[];
}

/** 색인 역할 코드의 화면 이름 */
const IDX_ROLE_LABEL: Record<string, string> = { C: "작곡", L: "작사", W: "작사·작곡", A: "편곡" };

export interface DeckProgress {
  /** origin: 시작 곡 크레딧 읽는 중, collect: 후보 모으는 중 */
  /** genius: 시작 곡 크레딧이 0명이라 Genius 인물을 MusicBrainz와 연결하는 중 (다음 카드를 잠시 기다림) */
  phase: "idle" | "origin" | "genius" | "collect" | "exhausted";
  done: number;
  total: number;
}

/** 지금 파는 사람 */
export interface DiggingPerson {
  id: string;
  name: string;
  disambiguation?: string;
  weight: number;
  /** 이 사람을 만난 담은 곡 (시작 곡 인물이면 없음) */
  fromTitle?: string;
  /** '계속'을 눌러 감쇠에서 빠진 사람 */
  pinned?: boolean;
}

/** 디깅 경로: 곡과 사람이 번갈아 */
export type PathStep = { kind: "song"; id: string; label: string } | { kind: "person"; id: string; label: string };

export interface DeckNotice {
  text: string;
  n: number;
  /** 예: 이전에 본 곡 때문에 후보가 0일 때 "다시 보기" (그 사람만 seen 무시) */
  action?: { label: string; personId: string };
}

export interface DeckEmptyState {
  text: string;
  sub?: string;
  /** "다시 보기" 대상 인물 ID ("*"면 전에 본 곡이 걸린 모든 인물) */
  rewatchPersonId?: string;
  /** 일시적인 조회 실패일 때 수동 재시도 버튼 표시 */
  canRetry?: boolean;
}

export interface DeckSnapshot {
  origin?: Origin;
  queue: DeckCard[];
  people: DiggingPerson[];
  path: PathStep[];
  focusId: string | null;
  mode: SoundMode;
  /** 마지막으로 합류한 사람들 (n이 바뀌면 새 알림) */
  joined: { names: string[]; n: number } | null;
  /** 덱이 알리는 한 줄 (n이 바뀌면 새 알림) */
  notice: DeckNotice | null;
  /** 대기열이 비었을 때 안내 문구·동작 */
  emptyState: DeckEmptyState | null;
  progress: DeckProgress;
  error: string | null;
}

/* ───────────── 이미 본 곡 (localStorage) ───────────── */

const SEEN_KEY = "dig:seen";

export function loadSeen(): string[] {
  try {
    const raw = localStorage.getItem(SEEN_KEY);
    const v = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function saveSeen(list: string[]) {
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify(list.slice(-DECK.SEEN_MAX)));
  } catch {
    /* 저장 실패는 무시 */
  }
}

/* ───────────── 소리 표시 ───────────── */

/** 시작 곡 대비 소리 차이 문구 (최대 2개). 기준값은 SOUND */
export function soundDiff(base: AudioFeatures, f: AudioFeatures): string[] {
  const dims: Array<{ d: number; up: string; down: string }> = [
    { d: f.energy - base.energy, up: "더 신나는", down: "더 잔잔한" },
    { d: f.valence - base.valence, up: "더 밝은", down: "더 어두운" },
    { d: f.danceability - base.danceability, up: "더 그루브한", down: "덜 그루브한" },
    { d: f.acousticness - base.acousticness, up: "더 어쿠스틱한", down: "더 전자적인" },
  ];
  const out = dims
    .filter((x) => Math.abs(x.d) >= SOUND.DIFF)
    .map((x) => ({ mag: Math.abs(x.d) / SOUND.DIFF, text: x.d > 0 ? x.up : x.down }));
  if (base.tempo > 0 && f.tempo > 0) {
    const dt = normTempo(f.tempo) - normTempo(base.tempo);
    if (Math.abs(dt) >= SOUND.TEMPO_DIFF)
      out.push({ mag: Math.abs(dt) / SOUND.TEMPO_DIFF, text: dt > 0 ? "더 빠른" : "더 느린" });
  }
  return out
    .sort((a, b) => b.mag - a.mag)
    .slice(0, SOUND.MAX_PHRASES)
    .map((x) => x.text);
}

export type SimLevel = "매우 비슷" | "비슷" | "다른 분위기";

export function simLevel(base: AudioFeatures, f: AudioFeatures): SimLevel {
  const s = similarity(base, f);
  return s >= SOUND.SIM_VERY ? "매우 비슷" : s >= SOUND.SIM_SIMILAR ? "비슷" : "다른 분위기";
}

/** 받침 있으면 "이", 없으면 "가" (영문 끝 자음 l·m·n·r·b·g·k·p·t·d 등도 한국어 발음 관례상 "이") */
export function josaIga(word: string): string {
  const t = word.trim();
  if (!t) return "가";
  const last = t.charCodeAt(t.length - 1);
  const code = last - 0xac00;
  if (code >= 0 && code < 11172) return code % 28 !== 0 ? "이" : "가";
  if (/[lmnrbdgkpt]$/i.test(t) && !/(?:le|me|ne|re|be|de|ge|ke|pe|te)$/i.test(t)) return "이";
  return "가";
}

/**
 * 이유 문장.
 * - 시작 곡 카드 자체: "Kenzie 작곡"
 * - 시작 곡 인물: "Kenzie 작곡 · 시작 곡과 같은 작곡"
 * - 담은 곡에서 만난 인물: "Supernova에서 만난 Dem Jointz가 작곡"
 * - 가수 축(핵심 크레딧이 없는 곡): "볼빨간사춘기가 부른 다른 곡"
 */
export function reasonText(v: Via, isOrigin = false): string {
  if (isOrigin) return `${v.name} ${v.role}`;
  if (v.role === PERFORMER_ROLE) {
    const sung = `${v.name}${josaIga(v.name)} 부른 다른 곡`;
    return v.fromTitle ? `${v.fromTitle}에서 만난 ${sung}` : sung;
  }
  if (v.fromTitle) return `${v.fromTitle}에서 만난 ${v.name}${josaIga(v.name)} ${v.role}`;
  return v.role === v.originRole
    ? `${v.name} ${v.role} · 시작 곡과 같은 ${v.role}`
    : `${v.name} ${v.role} · 시작 곡에선 ${v.originRole}`;
}

/** 소리 방향별 정렬 점수 (클수록 앞). 소리 데이터가 없으면 null */
export function modeScore(mode: SoundMode, base: AudioFeatures | null | undefined, f: AudioFeatures | null | undefined) {
  if (!f) return null;
  switch (mode) {
    case "energetic":
      return f.energy + 0.5 * f.danceability + 0.3 * normTempo(f.tempo);
    case "calm":
      return -f.energy + 0.5 * f.acousticness - 0.3 * normTempo(f.tempo);
    case "new":
      return base ? 1 - similarity(base, f) : null;
    default:
      return base ? similarity(base, f) : null;
  }
}

/**
 * "이미 담은 곡도 디깅에 보여주기" 설정이 꺼져 있을 때(showKept=false) 후보 제외 여부.
 * 시작 곡(isOrigin)에는 적용하지 않고 추천 후보에만 적용한다.
 */
export function isBlockedByKeptFilter(
  song: { id: string; isrc?: string | null; isrcs?: string[] },
  opts: { showKept: boolean; keptIds: Set<string>; keptIsrcs: Set<string> },
): boolean {
  if (opts.showKept) return false;
  if (opts.keptIds.has(song.id)) return true;
  if (song.isrc && opts.keptIsrcs.has(song.isrc.toUpperCase())) return true;
  if (song.isrcs?.some((i) => opts.keptIsrcs.has(i.toUpperCase()))) return true;
  return false;
}

/* ───────────── 시작 곡·Spotify 카드 보조 ───────────── */

export const isSpotifyCardId = (id: string): boolean => id.startsWith("sp:");
export const spotifyIdOf = (id: string): string | undefined => (id.startsWith("sp:") ? id.slice(3) : undefined);

/** 시작 화면에서 고른 Spotify 곡 임시 보관 (MusicBrainz 미등록·503 대체 시작용, 메모리) */
const rememberedSpotify = new Map<string, SpotifyTrack>();
export function rememberSpotifyTrack(t: SpotifyTrack) {
  rememberedSpotify.set(t.id, t);
}

/** 503·429·네트워크 오류처럼 잠시 뒤 다시 시도할 조회 실패인지 */
export function isTransientLookupError(e: unknown): boolean {
  if (e instanceof MbError || (e instanceof Error && e.name === "MbError")) {
    const s = (e as MbError).status;
    return s === 503 || s === 429 || s === 0 || s >= 500;
  }
  if (e instanceof ProxyError || (e instanceof Error && e.name === "ProxyError")) {
    const s = (e as ProxyError).status;
    return s === 429 || s === 503 || s === 0 || s >= 500;
  }
  return e instanceof TypeError;
}

const normArtist = (s: string | undefined) =>
  (s ?? "").toLowerCase().normalize("NFKC").replace(/[\s\p{P}\p{S}]+/gu, "");

/**
 * 가수 축 Spotify 보충 필터:
 * - 대상 가수의 Spotify ID를 확정해 그 가수 ID가 포함된 곡만 남긴다
 * - 반주·버전·메들리·비곡(60초 미만)·발매 전 녹음 제외, 같은 곡 합치기
 */
export function filterSingerSpotifyTracks(
  tracks: SpotifyTrack[],
  singerName: string,
  opts: { spotifyArtistId?: string; knownIsrc?: string; today?: string } = {},
): { artistId: string | null; tracks: SpotifyTrack[] } {
  const want = normArtist(singerName);
  let artistId = opts.spotifyArtistId ?? null;
  if (!artistId && opts.knownIsrc) {
    const isrcUpper = opts.knownIsrc.toUpperCase();
    const byIsrc = tracks.find((t) => t.isrc?.toUpperCase() === isrcUpper);
    if (byIsrc) {
      const exact = byIsrc.artists.find((a) => normArtist(a.name) === want || normArtist(a.nameEn) === want);
      artistId = (exact ?? byIsrc.artists[0])?.id ?? null;
    }
  }
  if (!artistId && want) {
    for (const t of tracks) {
      const hit = t.artists.find((a) => normArtist(a.name) === want || normArtist(a.nameEn) === want);
      if (hit) {
        artistId = hit.id;
        break;
      }
    }
  }
  if (!artistId) return { artistId: null, tracks: [] };
  const matched = tracks.filter(
    (t) =>
      t.artists.some((a) => a.id === artistId) &&
      !isBackingTrack(t.name) &&
      !isVersionRecording(t.name) &&
      !isMedleyTitle(t.name) &&
      !isNonSong({ lengthMs: t.duration_ms }) &&
      !isUnreleased(t.album.release_date, opts.today),
  );
  return { artistId, tracks: dedupeSpotifyTracks(matched) };
}

/**
 * 인물의 후보가 더 나오지 않을 때 이유별 문구·동작 구분:
 * - 조회 실패(503·429·네트워크) → 잠시 뒤 재시도 안내
 * - 이전 세션(dig:seen) 때문에 후보 0 → 전에 다 봤음 + 다시 보기(그 사람만 seen 무시)
 * - 이번 세션에서 다 봄(또는 찾을 수 있는 다른 곡 없음) → 찾을 수 있는 곡 다 봄
 */
export function personStatusNotice(
  name: string,
  p: { personId: string; failed?: boolean; madeCards: number; priorSeenCount: number },
): Omit<DeckNotice, "n"> {
  if (p.failed) {
    return { text: `${name}의 곡을 불러오지 못했어요. 잠시 뒤 다시 시도할게요` };
  }
  if (p.madeCards === 0 && p.priorSeenCount > 0) {
    return {
      text: `${name}의 곡은 전에 다 봤어요`,
      action: { label: "다시 보기", personId: p.personId },
    };
  }
  return { text: `${name}의 곡 중 찾을 수 있는 곡은 다 봤어요` };
}

export async function loadOrigin(id: string): Promise<Origin> {
  if (isSpotifyCardId(id)) {
    const spId = spotifyIdOf(id)!;
    const saved = rememberedSpotify.get(spId);
    const noted = loadNote().find((n) => n.id === id);
    const isrc = saved?.isrc ?? noted?.isrc;
    if (isrc) {
      try {
        const mbRec = await findRecordingByIsrc(isrc);
        if (mbRec) return await loadOrigin(mbRec.id);
      } catch {
        /* MusicBrainz 503·미등록이면 Spotify 정보로 시작 */
      }
    }
    const title = saved?.name ?? noted?.title;
    const artist = saved ? saved.artists.map((a) => a.name).join(", ") : noted?.artist;
    if (!title || !artist) throw new Error("시작 곡을 불러오지 못했습니다.");
    const artists: ArtistLite[] = saved
      ? saved.artists.map((a) => ({ id: `sp-artist:${a.id}`, name: a.name }))
      : [{ id: `sp-artist:${artist}`, name: artist }];
    return {
      id,
      title,
      artist,
      artists,
      primaryArtist: artists[0].id,
      credits: [],
      workIds: [],
      isrc: isrc ?? undefined,
      isrcBorrowed: false,
      features: isrc ? undefined : null,
      lengthMs: saved?.duration_ms ?? null,
      artistNames: artists.map((a) => a.name),
      cover: saved?.album.image ?? noted?.cover,
      spotifyArtistIds: saved?.artists.map((a) => a.id),
    };
  }
  const d = await getRecording(id);
  let isrc = d.isrcs[0];
  let isrcBorrowed = false;
  if (!isrc) {
    try {
      const fb = await findIsrcFallback(d);
      if (fb) {
        isrc = fb.isrc;
        isrcBorrowed = true;
      }
    } catch {
      /* ISRC 없이 진행 */
    }
  }
  return {
    id,
    title: d.title,
    artist: d.artist,
    artists: d.artists,
    primaryArtist: d.artists[0]?.id ?? d.artist,
    releaseGroupId: d.releaseGroupId,
    credits: d.credits,
    workIds: d.works.map((w) => w.id),
    isrc,
    isrcBorrowed,
    features: isrc ? undefined : null,
    lengthMs: d.length,
    yt: d.youtube.map(youtubeId).find((x): x is string => !!x),
    artistNames: d.artists.map((a) => a.name),
  };
}

interface SeedPerson {
  personId: string;
  name: string;
  disambiguation?: string;
  role: string;
  /** 가수 축 인물 (핵심 크레딧이 없는 곡에서만) */
  performer?: boolean;
  /** 이 곡에서의 핵심 역할 전부 (색인 조회 대상인지 판단) */
  roles: string[];
}

/** 색인이 가진 작품 크레딧 역할 (프로듀서 크레딧은 색인에 없다) */
const IDX_CREDIT_ROLES = ["작곡", "작사", "작사·작곡", "편곡"];

/** 색인(작품 크레딧)으로 조회할 수 있는 인물인지: 가수 축·프로듀서로만 나온 인물은 API 경로 */
function idxEligible(p: { performer?: boolean; roles: string[] }): boolean {
  return !p.performer && p.roles.some((r) => IDX_CREDIT_ROLES.includes(r));
}

/** 색인에서 '특수 목적 항목'([traditional], Various Artists 등)인 인물 ID. 색인이 꺼져 있으면 비어 있다 */
async function specialIds(credits: PersonCredit[], artists: ArtistLite[] = []): Promise<Set<string>> {
  const ids = new Set<string>();
  for (const c of credits) if (c.roles.some(isCoreRole)) ids.add(c.artist.id);
  for (const a of artists) if (a.id) ids.add(a.id);
  const out = new Set<string>();
  await Promise.all(
    [...ids].map(async (id) => {
      if (isSpecialPurpose(await getIdxPerson(id))) out.add(id);
    }),
  );
  return out;
}

/** 색인·Spotify 보충 경로 후보 항목 */
interface QItem extends PersonItem {
  viaIdx?: boolean;
  rep?: IdxRep;
  /** 작품 조각의 크레딧 */
  credits?: Array<[string, string]>;
  /** 가수 축 Spotify 보충 곡 */
  spTrack?: SpotifyTrack;
}

/** 가수로 쓰지 않는 특수 항목 */
const NOT_A_SINGER = /^(various artists|\[unknown\]|\[anonymous\]|\[no artist\])$/i;

/**
 * 한 곡에서 디깅할 인물 (고유 MBID 기준):
 * - 핵심 역할(작곡·작사·편곡·프로듀서) 참여자만. 리믹서·악기 같은 그 밖의 크레딧은 쓰지 않는다
 * - 핵심 크레딧이 0명일 때(형제 녹음 보충 후에도)만 가수를 가수 축으로 쓴다
 */
function seedPeople(credits: PersonCredit[], artists: ArtistLite[] = [], special: Set<string> = new Set()): SeedPerson[] {
  const seen = new Set<string>();
  const out: SeedPerson[] = [];
  for (const c of credits) {
    if (out.length >= DECK.MAX_PEOPLE) break;
    if (!c.roles.some(isCoreRole) || seen.has(c.artist.id) || special.has(c.artist.id)) continue;
    seen.add(c.artist.id);
    out.push({
      personId: c.artist.id,
      name: c.artist.name,
      disambiguation: c.artist.disambiguation,
      role: c.roles.find(isCoreRole)!,
      roles: c.roles.filter(isCoreRole),
    });
  }
  if (out.length) return out;
  for (const a of artists) {
    if (out.length >= DECK.MAX_PEOPLE) break;
    if (!a.id || seen.has(a.id) || NOT_A_SINGER.test(a.name) || special.has(a.id)) continue;
    seen.add(a.id);
    out.push({
      personId: a.id,
      name: a.name,
      disambiguation: a.disambiguation,
      role: PERFORMER_ROLE,
      performer: true,
      roles: [PERFORMER_ROLE],
    });
  }
  return out;
}

/** 목록 전체에서 고르게 n개 */
function spread<T>(list: T[], n: number): T[] {
  if (list.length <= n) return list;
  const out: T[] = [];
  const step = list.length / n;
  for (let i = 0; i < n; i++) out.push(list[Math.floor(i * step)]);
  return out;
}

/** 비중에 비례해 하나 뽑기 */
function weightedPick<T>(items: T[], w: (t: T) => number): T | undefined {
  const total = items.reduce((s, x) => s + Math.max(0, w(x)), 0);
  if (!items.length || total <= 0) return items[0];
  let r = Math.random() * total;
  for (const x of items) {
    r -= Math.max(0, w(x));
    if (r <= 0) return x;
  }
  return items[items.length - 1];
}

/** 미리듣기 조회에 쓰는 카드 정보 */
type PreviewTarget = {
  id: string;
  isrc?: string;
  isrcs?: string[];
  title: string;
  artist: string;
  workId?: string;
  lengthMs?: number | null;
  artistNames?: string[];
  artistIds?: string[];
};

interface PersonState {
  personId: string;
  name: string;
  disambiguation?: string;
  /** 이 인물을 만난 곡에서의 역할 */
  role: string;
  /** 가수 축 인물 */
  performer?: boolean;
  /** 이 곡에서의 핵심 역할 전부 */
  roles: string[];
  weight: number;
  /** 시작 곡에서 들어온 인물 (감쇠 제외) */
  origin?: boolean;
  fromTitle?: string;
  queue?: QItem[];
  exhausted: boolean;
  /** 이번 세션에서 이 인물로 만든(또는 이유에 붙인) 추천 카드 수 */
  madeCards: number;
  /** 이전 세션 기록(dig:seen) 때문에 걸러진 곡 수 */
  priorSeenCount: number;
  /** '다시 보기'를 눌러 이 사람에게만 seen을 무시 */
  ignoreSeen?: boolean;
  /** 503·429·네트워크 오류로 조회 실패 (소진으로 치지 않음) */
  failed?: boolean;
  retryPending?: boolean;
  retried?: boolean;
  /** 가수 축 Spotify 보충용 가수 ID·기준 ISRC */
  spotifyArtistId?: string;
  knownIsrc?: string;
}

/**
 * 카드가 넘어갈 때마다 나중에 합류한 사람(담기·디깅·가수 칩) 비중 감쇠 (×DECAY).
 * 시작 곡 인물·집중 중인 사람·'계속' 누른 사람은 제외.
 * DROP_BELOW 아래로 떨어진 사람은 따라가는 사람 목록에서 뺀다 (비중이 큰 사람 KEEP_AT_LEAST명은 남긴다)
 */
export function decayPeople<T extends { personId: string; weight: number; origin?: boolean }>(
  people: Map<string, T>,
  opts: { focusId?: string | null; pinned?: Set<string> } = {},
) {
  const exempt = (p: T) => !!p.origin || p.personId === opts.focusId || !!opts.pinned?.has(p.personId);
  for (const p of people.values()) if (!exempt(p)) p.weight *= WEIGHT.DECAY;
  const floor = WEIGHT.DROP_BELOW * WEIGHT.ORIGIN;
  const ranked = [...people.values()].sort((a, b) => b.weight - a.weight);
  const keep = new Set(ranked.slice(0, WEIGHT.KEEP_AT_LEAST).map((p) => p.personId));
  for (const p of ranked) {
    if (p.weight < floor && !exempt(p) && !keep.has(p.personId)) people.delete(p.personId);
  }
}

/* ───────────── 덱 ───────────── */

/**
 * 스와이프 카드 대기열.
 * - 사람별 비중: 시작 곡 크레딧 인물 1.0. 담으면 그 곡의 크레딧 인물 +1.0(새 인물은 합류), 넘기면 데려온 인물 −0.3
 * - 다음 후보 인물은 비중에 비례해 뽑는다. 집중 중이면 그 사람 비중 × FOCUS
 * - 후보는 점진적으로 모으고(1장이라도 준비되면 표시), 녹음은 rid 검색 한 번으로 묶어 조회
 * - 다양성: 같은 가수는 연속 ARTIST_WINDOW장 안에 1곡, CONTRAST_EVERY장마다 '다른 분위기' 카드
 * - 소리 방향(비슷하게/더 신나게/더 잔잔하게/새롭게)은 대기열 정렬 기준만 바꾼다
 * - 제외: 이미 본 곡, 시작 곡과 같은 작품, 같은 제목(커버·버전), 반주 버전
 */
export class Deck {
  private origin_: Origin | undefined;
  private queue: DeckCard[] = [];
  private pool: DeckCard[] = [];
  private people = new Map<string, PersonState>();
  private path: PathStep[] = [];
  private focusId: string | null = null;
  /** '계속'을 누른 사람: 감쇠하지 않는다 */
  private pinned = new Set<string>();
  private mode: SoundMode = "similar";
  private joined: { names: string[]; n: number } | null = null;
  private notice: DeckNotice | null = null;
  private served = 0;
  private contrastDebt = 0;
  private recentArtists: string[] = [];
  private titles = new Set<string>();
  private seen: Set<string>;
  private seenList: string[];
  /** 이번 세션에서 이미 지나간(또는 시작 곡인) 녹음 ID */
  private sessionSeen = new Set<string>();
  /** "이미 담은 곡도 디깅에 보여주기" 설정 (기본 false = 담은 곡 후보 제외) */
  private showKept = false;
  private keptIds = new Set<string>();
  private keptIsrcs = new Set<string>();
  private retryTimers = new Set<ReturnType<typeof setTimeout>>();
  private originDepletedNotified = false;
  private progress: DeckProgress = { phase: "idle", done: 0, total: 0 };
  private error: string | null = null;
  private ctl: AbortController | null = null;
  private running = false;
  /** 시작 곡 크레딧 0명: Genius 연결을 최대 GENIUS_WAIT_MS 기다렸다가 다음 카드를 채운다 */
  private geniusGate: Promise<void> | null = null;
  private openGeniusGate: (() => void) | null = null;
  /** 첫 회차는 Genius로 연결된 사람 곡부터 */
  private firstFrom = new Set<string>();
  private exhausted = false;
  private listeners = new Set<(s: DeckSnapshot) => void>();
  /** 곡별 미리듣기 조회 (진행 중·완료). 앞 카드 미리 받기와 재생 요청이 같은 조회를 함께 쓴다. 메모리에만 둔다 */
  private previews = new Map<string, Promise<PreviewResult | null>>();

  constructor() {
    this.seenList = loadSeen();
    this.seen = new Set(this.seenList);
  }

  subscribe(fn: (s: DeckSnapshot) => void) {
    this.listeners.add(fn);
    fn(this.snapshot());
    return () => {
      this.listeners.delete(fn);
    };
  }

  /** 동명이인(같은 이름, 다른 MBID)이 함께 있을 때만 disambiguation을 붙여 구분 표시 */
  private displayName(personId: string, fallbackName: string, disambiguation?: string): string {
    const p = this.people.get(personId);
    const name = p?.name ?? fallbackName;
    const dis = p?.disambiguation ?? disambiguation;
    if (!dis) return name;
    let sameNameCount = 0;
    for (const other of this.people.values()) {
      if (other.name === name) sameNameCount++;
    }
    return sameNameCount > 1 ? `${name} (${dis})` : name;
  }

  private computeEmptyState(): DeckEmptyState | null {
    if (this.queue.length > 0 || this.error || !this.origin_) return null;
    const all = [...this.people.values()];
    const hasLive = all.some((p) => !p.exhausted && !p.failed);
    if (!hasLive && all.some((p) => p.failed)) {
      const failedList = all.filter((p) => p.failed);
      const single = all.length === 1 ? all[0] : failedList.length === 1 ? failedList[0] : undefined;
      return {
        text: single
          ? `${this.displayName(single.personId, single.name, single.disambiguation)}의 곡을 불러오지 못했어요. 잠시 뒤 다시 시도할게요`
          : "곡을 불러오지 못했어요. 잠시 뒤 다시 시도할게요",
        canRetry: true,
      };
    }
    if (!this.exhausted) return null;
    const totalMade = all.reduce((s, p) => s + p.madeCards, 0);
    const prior = all.filter((p) => p.madeCards === 0 && p.priorSeenCount > 0);
    if (totalMade === 0 && prior.length > 0) {
      const single = all.length === 1 ? all[0] : prior.length === 1 ? prior[0] : undefined;
      return {
        text: single
          ? `${this.displayName(single.personId, single.name, single.disambiguation)}의 곡은 전에 다 봤어요`
          : "이 사람들의 곡은 전에 다 봤어요",
        sub: "다시 보기를 누르면 전에 본 곡도 다시 나와요.",
        rewatchPersonId: single ? single.personId : "*",
      };
    }
    const single = all.length === 1 ? all[0] : undefined;
    return {
      text: single
        ? `${this.displayName(single.personId, single.name, single.disambiguation)}의 곡 중 찾을 수 있는 곡은 다 봤어요`
        : "이 사람들의 곡 중 찾을 수 있는 곡은 다 봤어요",
      sub: this.focusId ? "집중을 풀면 다른 사람 곡이 이어서 나와요." : "다른 곡으로 새로 시작해 보세요.",
    };
  }

  snapshot(): DeckSnapshot {
    return {
      origin: this.origin_,
      queue: this.queue.map((c) => ({
        ...c,
        via: c.via.map((v) => ({
          ...v,
          name: this.displayName(v.personId, v.name, v.disambiguation),
        })),
      })),
      people: [...this.people.values()]
        .filter((p) => !p.exhausted || p.weight > WEIGHT.MIN)
        .map((p) => ({
          id: p.personId,
          name: this.displayName(p.personId, p.name, p.disambiguation),
          disambiguation: p.disambiguation,
          weight: p.weight,
          fromTitle: p.fromTitle,
          pinned: this.pinned.has(p.personId),
        }))
        .sort((a, b) => b.weight - a.weight),
      path: this.path.map((s) =>
        s.kind === "person" ? { ...s, label: this.displayName(s.id, s.label) } : s,
      ),
      focusId: this.focusId,
      mode: this.mode,
      joined: this.joined,
      notice: this.notice,
      emptyState: this.computeEmptyState(),
      progress: { ...this.progress },
      error: this.error,
    };
  }

  private emit() {
    this.traceReady();
    const s = this.snapshot();
    this.listeners.forEach((l) => l(s));
  }

  /** 비교용 개발자 콘솔 로그: 추천 카드가 처음 대기열에 들어온 시각 (시작 후 ms)과 이유 문장 */
  private traceT0 = 0;
  private traceIds = new Set<string>();
  private traceReady() {
    for (const c of this.queue) {
      if (c.isOrigin || this.traceIds.has(c.id)) continue;
      this.traceIds.add(c.id);
      const v = c.via[0];
      const reason = v ? reasonText({ ...v, name: this.displayName(v.personId, v.name, v.disambiguation) }) : "";
      console.info(
        `[dig] card ${this.traceIds.size} ready +${Math.round(performance.now() - this.traceT0)}ms | ${c.title} - ${c.artist} | ${reason}`,
      );
    }
  }

  get origin(): Origin | undefined {
    return this.origin_;
  }

  private clearRetryTimers() {
    for (const t of this.retryTimers) clearTimeout(t);
    this.retryTimers.clear();
  }

  dispose() {
    this.ctl?.abort();
    this.clearRetryTimers();
    this.listeners.clear();
  }

  private effWeight(p: PersonState): number {
    return p.weight * (this.focusId === p.personId ? WEIGHT.FOCUS : 1);
  }

  /** 새 시작 곡으로 처음부터 */
  async start(id: string) {
    this.ctl?.abort();
    this.clearRetryTimers();
    const ctl = new AbortController();
    this.ctl = ctl;
    this.origin_ = undefined;
    this.queue = [];
    this.pool = [];
    this.people = new Map();
    this.path = [];
    this.focusId = null;
    this.pinned = new Set();
    this.joined = null;
    this.notice = null;
    this.recentArtists = [];
    this.served = 0;
    this.contrastDebt = 0;
    this.titles = new Set();
    this.sessionSeen = new Set();
    this.originDepletedNotified = false;
    this.error = null;
    this.exhausted = false;
    this.progress = { phase: "origin", done: 0, total: 1 };
    this.traceT0 = performance.now();
    this.traceIds = new Set();
    this.emit();

    let o: Origin;
    try {
      o = await loadOrigin(id);
    } catch (e) {
      if (ctl.signal.aborted) return;
      this.error = e instanceof Error ? e.message : "시작 곡을 불러오지 못했습니다.";
      this.progress = { phase: "idle", done: 0, total: 0 };
      this.emit();
      return;
    }
    if (ctl.signal.aborted) return;
    this.origin_ = o;
    this.sessionSeen.add(o.id);
    this.titles.add(normalizeTitle(o.title));
    this.path = [{ kind: "song", id: o.id, label: o.title }];
    const special = await specialIds(o.credits, o.artists);
    if (ctl.signal.aborted) return;
    const initialPeople = seedPeople(o.credits, o.artists, special);
    initialPeople.forEach((p, idx) => {
      this.people.set(p.personId, {
        ...p,
        weight: p.performer ? WEIGHT.PERFORMER : WEIGHT.ORIGIN,
        origin: true,
        exhausted: false,
        madeCards: 0,
        priorSeenCount: 0,
        knownIsrc: o.isrc,
        spotifyArtistId: p.performer ? o.spotifyArtistIds?.[idx] : undefined,
      });
    });
    const originCard: DeckCard = {
      id: o.id,
      title: o.title,
      artist: o.artist,
      primaryArtist: o.primaryArtist,
      isrc: o.isrc,
      releaseGroupId: o.releaseGroupId,
      cover: o.cover,
      via: initialPeople.map((p) => ({
        personId: p.personId,
        name: p.name,
        disambiguation: p.disambiguation,
        originRole: p.role,
        role: p.role,
      })),
      isOrigin: true,
      // 이 곡을 만든 사람: 핵심 크레딧 전원 (시드 인원 MAX_PEOPLE명으로 잘리지 않게)
      credits: o.credits
        .filter((c) => c.roles.some(isCoreRole))
        .map((c) => ({
          personId: c.artist.id,
          name: c.artist.name,
          disambiguation: c.artist.disambiguation,
          role: c.roles.find(isCoreRole)!,
          roles: c.roles.filter(isCoreRole),
        })),
      features: o.features,
      workId: o.workIds[0],
      lengthMs: o.lengthMs,
      yt: o.yt,
      artistNames: o.artistNames,
      artistIds: o.artists.map((a) => a.id),
      spotifyArtistIds: o.spotifyArtistIds,
    };
    this.queue = [originCard];
    this.recentArtists = [originCard.primaryArtist];
    this.prefetch();
    if (!this.people.size) this.exhausted = true;
    this.emit();

    // 시작 곡 소리 특성은 기다리지 않고 따로 불러온다
    if (o.features === undefined && o.isrc) {
      getFeatures(o.isrc).then(
        (f) => {
          o.features = f;
          if (this.queue[0]?.isOrigin) this.queue[0].features = f;
          this.requeue();
          this.fillQueue();
          this.emit();
        },
        () => {
          o.features = null;
          if (this.queue[0]?.isOrigin) this.queue[0].features = null;
          this.emit();
        },
      );
    }
    // MusicBrainz 핵심 크레딧이 0명이면 Genius 크레딧을 MusicBrainz 인물로 연결해 시작 곡 인물로 넣는다.
    // 다음 카드는 연결을 최대 GENIUS_WAIT_MS 기다렸다 채운다 (1명이라도 연결되면 바로)
    if (!o.credits.some((c) => c.roles.some(isCoreRole))) {
      this.geniusGate = new Promise<void>((res) => {
        const t = setTimeout(res, DECK.GENIUS_WAIT_MS);
        this.openGeniusGate = () => {
          clearTimeout(t);
          res();
        };
      });
      void this.seedFromGenius(o, ctl).finally(() => this.openGeniusGate?.());
    }
    void this.collect();
  }

  /** Genius 인물 → 덱에 넣을 인물 정보 (역할은 작곡·작사·작사·작곡·편곡·프로듀서 중 첫 번째) */
  private static geniusRole(roles: string[]): string {
    return [...roles].sort((a, b) => roleRank([a]) - roleRank([b]))[0] ?? "작곡";
  }

  /**
   * 시작 곡 크레딧이 MusicBrainz에 없을 때: Genius 인물(최대 MAX_PEOPLE명, 작곡·편곡·작사 순)을 차례로 연결해
   * 연결된 사람을 시작 곡 인물(비중 ORIGIN)로 넣는다. 가수 축(PERFORMER)보다 앞서므로 카드가 그 사람들 쪽으로 채워진다
   */
  private async seedFromGenius(o: Origin, ctl: AbortController) {
    let g: GeniusCredits;
    try {
      g = await geniusCredits({ title: o.title, artist: o.artist, isrc: o.isrc });
    } catch {
      return;
    }
    if (ctl.signal.aborted || !g.found) return;
    const order = ["작곡", "작사·작곡", "편곡", "작사", "프로듀서"];
    const rank = (p: GeniusPerson) => Math.min(...p.roles.map((r) => (order.indexOf(r) + 1 || 99) - 1));
    const sorted = [...g.people].sort((a, b) => rank(a) - rank(b)).slice(0, DECK.MAX_PEOPLE);
    // 작곡·편곡 GENIUS_FIRST명을 먼저 (기다리는 다음 카드가 이 사람들로 채워진다), 나머지는 그 뒤에
    const isMaker = (p: GeniusPerson) => p.roles.some((r) => r === "작곡" || r === "작사·작곡" || r === "편곡");
    const first = sorted.filter(isMaker).slice(0, DECK.GENIUS_FIRST);
    const people = [...first, ...sorted.filter((p) => !first.includes(p))];
    const linkedIds: string[] = [];
    const add = (p: GeniusPerson, linked: { personId: string; name: string } | null) => {
      if (!linked || this.people.has(linked.personId)) {
        this.emit(); // 실패도 칩 표시(연결 안 됨)에 반영
        return;
      }
      linkedIds.push(linked.personId);
      const role = Deck.geniusRole(p.roles);
      this.people.set(linked.personId, {
        personId: linked.personId,
        name: linked.name,
        role,
        roles: p.roles,
        weight: WEIGHT.ORIGIN,
        origin: true,
        exhausted: false,
        madeCards: 0,
        priorSeenCount: 0,
      });
      const oc = this.queue.find((c) => c.isOrigin);
      if (oc && !oc.via.some((v) => v.personId === linked.personId))
        oc.via.push({ personId: linked.personId, name: linked.name, originRole: role, role });
      this.exhausted = false;
      if (this.geniusGate) {
        // 다음 카드를 기다리는 중: 이 사람 곡부터 채우도록 문을 연다
        this.firstFrom.add(linked.personId);
        this.openGeniusGate?.();
      } else {
        this.requeue();
      }
      this.emit();
      void this.collect();
    };
    // 먼저 하는 작곡·편곡 연결은 보통 우선순위 (미리듣기 등 낮은 순위 요청보다 앞서 대기 시간 안에 끝나도록)
    const opts = (low = true) => ({ low, signal: ctl.signal, peers: [...linkedIds] });
    const retry: GeniusPerson[] = [];
    for (const p of people) {
      const linked = await linkGeniusPerson(p.name, opts(!first.includes(p)));
      if (ctl.signal.aborted) return;
      if (!linked && transientFail(p.name)) retry.push(p);
      add(p, linked);
    }
    this.openGeniusGate?.();
    // MusicBrainz 503으로 실패한 연결(저장하지 않은 실패)만 GENIUS_RETRY_MS 뒤 1회 다시
    if (!retry.length) return;
    await new Promise((r) => setTimeout(r, DECK.GENIUS_RETRY_MS));
    for (const p of retry) {
      if (ctl.signal.aborted) return;
      const linked = await linkGeniusPerson(p.name, opts());
      if (ctl.signal.aborted) return;
      console.info(`[genius] retry ${p.name}: ${linked ? "linked" : "no"}`);
      add(p, linked);
    }
  }

  /**
   * 카드의 Genius 칩을 눌렀을 때: MusicBrainz 인물로 연결되면 그 사람으로 집중·디깅 (따라가는 사람에 합류).
   * 연결되지 않으면 false
   */
  async digGenius(p: { name: string; roles: string[] }, fromTitle?: string): Promise<boolean> {
    // 같은 곡에서 이미 연결된 Genius 인물 (별칭만 맞을 때의 공동 크레딧 근거)
    const sameSong = (c: DeckCard): GeniusPerson[] => (c.genius?.found ? c.genius.people : []);
    const card = [...this.queue, ...this.pool].find((c) => sameSong(c).some((x) => x.name === p.name));
    const peers = (card ? sameSong(card) : [])
      .filter((x) => x.name !== p.name)
      .map((x) => linkedNow(x.name)?.personId)
      .filter((x): x is string => !!x);
    const linked = await linkGeniusPerson(p.name, { peers });
    if (!linked) {
      this.emit();
      return false;
    }
    this.digPerson({ personId: linked.personId, name: linked.name, role: Deck.geniusRole(p.roles), roles: p.roles }, fromTitle);
    return true;
  }

  /** 넘기기: 시작 곡이 아닌 추천 카드면 데려온 인물 비중 −SKIP */
  skip(): DeckCard | undefined {
    const card = this.queue[0];
    if (card && !card.isOrigin) {
      const p = this.people.get(card.via[0]?.personId ?? "");
      if (p) p.weight = Math.max(WEIGHT.MIN, p.weight - WEIGHT.SKIP);
    }
    return this.advance();
  }

  /**
   * 담기: 저장(노트는 화면 쪽) + 방향. 이 곡의 크레딧 인물을 뒤에서 읽어 비중을 더한다.
   * 시작 곡 카드 자체를 담을 때는 노트에 저장만 하고 첫 추천 카드로 넘어간다.
   */
  keep(boostOrigin = false): DeckCard | undefined {
    const card = this.queue[0];
    if (!card) return undefined;
    if (card.isOrigin) {
      if (boostOrigin) {
        for (const v of card.via) {
          const p = this.people.get(v.personId);
          if (p) p.weight += WEIGHT.KEEP;
        }
      }
      return this.advance();
    }
    const lead = card.via[0];
    if (lead && this.path[this.path.length - 1]?.id !== lead.personId)
      this.path.push({ kind: "person", id: lead.personId, label: lead.name });
    this.path.push({ kind: "song", id: card.id, label: card.title });
    // 데려온 인물은 바로 비중을 더한다 (크레딧을 읽기 전에도 방향이 바뀌도록)
    for (const v of card.via) {
      const p = this.people.get(v.personId);
      if (p) p.weight += WEIGHT.KEEP;
    }
    const out = this.advance();
    // 지금 보이는 다음 카드는 두고, 그 뒤 대기열은 새 비중으로 다시 고른다
    this.requeue();
    this.emit();
    void this.absorbCredits(card);
    return out;
  }

  /** 담은 곡의 크레딧 인물을 비중에 더하거나 새로 합류시킨다 (뒤에서) */
  private async absorbCredits(card: DeckCard) {
    const ctl = this.ctl;
    if (!ctl) return;
    try {
      const already = new Set(card.via.map((v) => v.personId));
      const added: string[] = [];
      if (isSpotifyCardId(card.id)) {
        const g = card.genius ?? (await geniusCredits({ title: card.title, artist: card.artist, isrc: card.isrc }));
        if (ctl.signal.aborted || !g?.found) return;
        const peers = g.people.map((x) => linkedNow(x.name)?.personId).filter((x): x is string => !!x);
        for (const gp of g.people.slice(0, DECK.MAX_PEOPLE)) {
          const linked = linkedNow(gp.name) ?? (await linkGeniusPerson(gp.name, { low: true, signal: ctl.signal, peers }));
          if (ctl.signal.aborted) return;
          if (!linked || already.has(linked.personId)) continue;
          already.add(linked.personId);
          peers.push(linked.personId);
          const existing = this.people.get(linked.personId);
          if (existing) {
            existing.weight += WEIGHT.KEEP;
          } else {
            const role = Deck.geniusRole(gp.roles);
            this.people.set(linked.personId, {
              personId: linked.personId,
              name: linked.name,
              role,
              roles: gp.roles,
              weight: WEIGHT.KEEP,
              fromTitle: card.title,
              exhausted: false,
              madeCards: 0,
              priorSeenCount: 0,
            });
            added.push(this.displayName(linked.personId, linked.name));
          }
        }
      } else {
        const d = await getRecording(card.id);
        if (ctl.signal.aborted) return;
        const special = await specialIds(d.credits, d.artists);
        if (ctl.signal.aborted) return;
        // 가수 축은 사용자가 직접 고른 경우에만: 담은 곡의 가수는 자동으로 합류시키지 않는다
        for (const c of seedPeople(d.credits, [], special)) {
          if (already.has(c.personId)) continue; // 데려온 인물은 이미 더함
          const p = this.people.get(c.personId);
          if (p) {
            p.weight += WEIGHT.KEEP;
          } else {
            this.people.set(c.personId, {
              personId: c.personId,
              name: c.name,
              disambiguation: c.disambiguation,
              role: c.role,
              performer: c.performer,
              roles: c.roles,
              weight: c.performer ? WEIGHT.PERFORMER : WEIGHT.KEEP,
              fromTitle: card.title,
              exhausted: false,
              madeCards: 0,
              priorSeenCount: 0,
            });
            added.push(this.displayName(c.personId, c.name, c.disambiguation));
          }
        }
      }
      if (added.length) {
        this.joined = { names: added, n: (this.joined?.n ?? 0) + 1 };
        this.exhausted = false;
      }
      this.requeue();
      this.emit();
      void this.collect();
    } catch {
      /* 크레딧을 못 읽으면 비중만 그대로 */
    }
  }

  /** 카드의 인물 이름을 누르면 그 사람에게 집중. 같은 사람을 다시 누르거나 null이면 해제 */
  focus(personId: string | null) {
    this.focusId = personId && this.focusId !== personId ? personId : null;
    const p = personId ? this.people.get(personId) : undefined;
    if (p) {
      p.exhausted = p.exhausted && !!p.queue && p.queue.length === 0;
      if (p.failed && !p.retryPending) p.failed = false;
    }
    // 대기열 뒤쪽(지금 카드 제외)을 새 비중으로 다시 고른다
    this.requeue();
    this.emit();
    void this.collect();
  }

  /** '다시 보기': 이 사람에게만 이전 세션 기록(dig:seen)을 무시하고 다시 후보를 모은다 ("*"면 걸린 모든 인물) */
  rewatch(personId: string) {
    if (personId === "*") {
      for (const p of this.people.values()) {
        if (p.priorSeenCount > 0) {
          p.ignoreSeen = true;
          p.exhausted = false;
          p.failed = false;
          p.priorSeenCount = 0;
          p.queue = undefined;
        }
      }
      this.exhausted = false;
      this.originDepletedNotified = false;
      this.requeue();
      this.emit();
      void this.collect();
      return;
    }
    const p = this.people.get(personId);
    if (!p) return;
    p.ignoreSeen = true;
    p.exhausted = false;
    p.failed = false;
    p.priorSeenCount = 0;
    p.queue = undefined;
    this.exhausted = false;
    this.originDepletedNotified = false;
    this.focusId = personId;
    this.requeue();
    this.emit();
    void this.collect();
  }

  /** 503·429·네트워크 오류로 실패한 인물: 소진으로 치지 않고 PERSON_RETRY_MS 뒤 1회 자동 재시도 */
  private markPersonFailed(p: PersonState) {
    const ctl = this.ctl;
    p.failed = true;
    p.exhausted = false;
    if (!p.retried && ctl && !ctl.signal.aborted) {
      p.retried = true;
      p.retryPending = true;
      const timer = setTimeout(() => {
        this.retryTimers.delete(timer);
        if (ctl.signal.aborted) return;
        p.retryPending = false;
        p.failed = false;
        this.originDepletedNotified = false;
        this.emit();
        void this.collect();
      }, DECK.PERSON_RETRY_MS);
      this.retryTimers.add(timer);
    }
  }

  /**
   * 소리 방향 바꾸기: 지금 보이는 카드는 두고, 바로 다음 카드부터 새 기준으로 다시 고른다.
   * 알림용으로 지금 후보 중 맞는 곡 수를 돌려준다 (같은 방향을 다시 누르면 null)
   */
  setMode(mode: SoundMode): { baseTitle: string | null; n: number; pending: number } | null {
    if (this.mode === mode) return null;
    this.mode = mode;
    this.requeue();
    this.emit();
    const base = this.origin_?.features;
    const cands = [...this.queue.slice(1), ...this.pool];
    return {
      baseTitle: base ? (this.origin_?.title ?? null) : null,
      n: base ? cands.filter((c) => c.features && modeMatch(mode, base, c.features)).length : 0,
      pending: cands.filter((c) => c.features === undefined).length,
    };
  }

  /** 지금 보이는 카드는 두고, 나머지 대기열 카드를 후보로 돌려 새 기준으로 다시 고른다 */
  private requeue() {
    if (this.queue.length > 1) {
      const rest = this.queue.splice(1);
      this.pool.unshift(...rest);
      this.served = Math.max(0, this.served - rest.length);
      this.recentArtists = this.queue.map((c) => c.primaryArtist).slice(-(DECK.ARTIST_WINDOW - 1));
      this.fillQueue();
    }
    // 새로 앞에 온 카드는 미리듣기가 없을 수 있으니 바로 받아 둔다 (넘길 때 바로 재생되도록)
    this.prefetch();
  }

  private decay() {
    decayPeople(this.people, { focusId: this.focusId, pinned: this.pinned });
  }

  /** '계속': 이 사람은 감쇠하지 않는다 (다시 누르면 해제) */
  pin(personId: string) {
    if (this.pinned.has(personId)) this.pinned.delete(personId);
    else if (this.people.has(personId)) this.pinned.add(personId);
    this.emit();
  }

  /** 맨 앞 카드 처리. 이미 본 곡으로 기록하고 다음 카드로 */
  private advance(): DeckCard | undefined {
    const card = this.queue.shift();
    if (card) this.markSeen(card.id);
    this.decay();
    if (this.releaseFocusIfDone()) return card;
    this.fillQueue();
    this.prefetch();
    this.emit();
    void this.collect();
    return card;
  }

  retry() {
    this.error = null;
    if (!this.origin_) return;
    for (const p of this.people.values()) {
      if (p.failed) {
        p.failed = false;
        p.retried = false;
        p.retryPending = false;
      }
    }
    this.exhausted = false;
    this.originDepletedNotified = false;
    void this.collect();
  }

  private markSeen(id: string) {
    this.sessionSeen.add(id);
    if (this.seen.has(id)) return;
    this.seen.add(id);
    this.seenList.push(id);
    saveSeen(this.seenList);
  }

  /** 이번 세션 이전에 본 곡(dig:seen) 때문에 걸러지는지 확인하고 기록 */
  private isBlockedBySeen(p: PersonState, recId: string): boolean {
    if (this.sessionSeen.has(recId)) return true;
    if (p.ignoreSeen || !this.seen.has(recId)) return false;
    p.priorSeenCount++;
    return true;
  }

  /**
   * 더 모아야 하는지: 같은 가수 규칙 때문에 지금 못 쓰는 후보는 세지 않는다
   * (한 가수 곡만 쌓여 대기열이 멈추는 것 방지). 후보는 POOL_MAX까지만 쌓는다.
   */
  /** 집중 중이면 그 인물이 데려온 후보만, 아니면 전체 후보 */
  private cands(): DeckCard[] {
    const id = this.focusId;
    return id ? this.pool.filter((c) => c.via.some((v) => v.personId === id)) : this.pool;
  }

  /** 지금 집중 중인 (아직 후보가 남은) 인물. 없으면 undefined */
  private focusedLive(): PersonState | undefined {
    const p = this.focusId ? this.people.get(this.focusId) : undefined;
    return p && !p.exhausted && !p.failed ? p : undefined;
  }

  /**
   * 집중한 인물의 후보가 떨어졌거나 조회가 실패했으면 이유별 알림을 남기고 집중을 푼다.
   * 지금 보이는 카드·대기열·후보 어디에도 그 인물 카드가 없고, 그 인물의 곡 목록도 더 진행할 수 없을 때.
   */
  private releaseFocusIfDone(): boolean {
    const id = this.focusId;
    if (!id || this.focusedLive()) return false;
    if ([...this.queue, ...this.pool].some((c) => !c.isOrigin && c.via.some((v) => v.personId === id))) return false;
    const p = this.people.get(id);
    const name = p ? this.displayName(id, p.name, p.disambiguation) : "";
    this.focusId = null;
    const info = p && name ? personStatusNotice(name, p) : { text: "집중을 풀었어요" };
    this.notice = { ...info, n: (this.notice?.n ?? 0) + 1 };
    this.exhausted = false;
    this.requeue();
    this.emit();
    void this.collect();
    return true;
  }

  /** 후보가 아직 없는 (살아 있는) 인물들의 비중 몫. 집중 중이면 그 인물만 본다 */
  private pendingShare(): number {
    const f = this.focusedLive();
    const live = f ? [f] : [...this.people.values()].filter((p) => !p.exhausted && !p.failed);
    const total = live.reduce((t, p) => t + this.effWeight(p), 0);
    if (total <= 0) return 0;
    const has = new Set(this.pool.filter((c) => this.artistOk(c)).map((c) => c.via[0].personId));
    const pending = live.filter((p) => !has.has(p.personId)).reduce((t, p) => t + this.effWeight(p), 0);
    return pending / total;
  }

  private needMore(): boolean {
    const anyLive = [...this.people.values()].some((p) => !p.exhausted && !p.failed);
    if (!anyLive) return false;
    if (this.focusId) {
      // 집중 중: 그 인물 후보만 모은다 (바닥났으면 그만 모으고 집중을 푼다)
      const p = this.focusedLive();
      if (!p || this.pool.length >= DECK.POOL_HARD_MAX) return false;
      const mine = [...this.queue.slice(1), ...this.pool].filter(
        (c) => !c.isOrigin && c.via.some((v) => v.personId === this.focusId),
      ).length;
      return mine < DECK.QUEUE_MIN + DECK.POOL_EXTRA;
    }
    if (this.pool.length >= DECK.POOL_HARD_MAX) return false;
    if (this.pendingShare() >= DECK.WAIT_SHARE) return true;
    if (this.pool.length >= DECK.POOL_MAX) return false;
    const usable = this.pool.filter((c) => this.artistOk(c)).length;
    return this.queue.length + usable < DECK.QUEUE_MIN + DECK.POOL_EXTRA;
  }

  private async collect() {
    if (this.running) return;
    const ctl = this.ctl;
    if (!ctl || !this.origin_) return;
    this.running = true;
    const opts = { low: true as const, signal: ctl.signal };
    try {
      if (this.geniusGate) {
        this.progress = { phase: "genius", done: 0, total: 0 };
        this.emit();
        const gate = this.geniusGate;
        await gate;
        if (this.geniusGate === gate) {
          this.geniusGate = null;
          this.openGeniusGate = null;
        }
        if (ctl.signal.aborted) return;
      }
      while (!ctl.signal.aborted && !this.exhausted && this.needMore()) {
        await this.round(opts);
        this.fillQueue();
        this.prefetch();
        this.emit();
      }
      if (!ctl.signal.aborted && this.releaseFocusIfDone()) return;
      if (!ctl.signal.aborted) {
        const all = [...this.people.values()];
        if (all.length > 0 && all.every((p) => p.exhausted)) this.exhausted = true;
        // 추천 후보가 0장인 채로 모든 인물이 실패 또는 이전 세션 seen으로 막혔으면 한 번 알려 준다
        if (
          !this.originDepletedNotified &&
          this.pool.length === 0 &&
          this.queue.every((c) => c.isOrigin) &&
          all.length > 0 &&
          all.every((p) => p.failed || (p.exhausted && p.madeCards === 0 && p.priorSeenCount > 0))
        ) {
          this.originDepletedNotified = true;
          const target = all.length === 1 ? all[0] : all.find((p) => p.failed) ?? all[0];
          const name = this.displayName(target.personId, target.name, target.disambiguation);
          const info = personStatusNotice(name, target);
          this.notice = { ...info, n: (this.notice?.n ?? 0) + 1 };
        }
        this.progress = { phase: this.exhausted ? "exhausted" : "idle", done: 0, total: 0 };
        if (this.exhausted) this.fillQueue(true);
        this.emit();
      }
    } catch (e) {
      if (!(e instanceof AbortedError) && !ctl.signal.aborted) {
        this.error = e instanceof Error ? e.message : "후보를 모으지 못했습니다.";
        this.progress = { phase: "idle", done: 0, total: 0 };
        this.emit();
      }
    } finally {
      this.running = false;
      if (this.ctl !== ctl && this.ctl && !this.ctl.signal.aborted) void this.collect();
    }
  }

  private isBlockedByKept(id: string, isrcs?: Array<string | undefined>): boolean {
    const clean = (isrcs ?? []).filter((x): x is string => !!x);
    return isBlockedByKeptFilter(
      { id, isrcs: clean },
      { showKept: this.showKept, keptIds: this.keptIds, keptIsrcs: this.keptIsrcs },
    );
  }

  /** 담은 곡 후보 제외/표시 설정 동기화 (꺼지면 대기 중인 비시작 후보에서도 즉시 제외) */
  setKeptFilter(opts: { showKept: boolean; keptIds: Iterable<string>; keptIsrcs: Iterable<string> }) {
    this.showKept = opts.showKept;
    this.keptIds = new Set(opts.keptIds);
    this.keptIsrcs = new Set([...opts.keptIsrcs].map((i) => i.toUpperCase()));
    if (!this.showKept) {
      this.pool = this.pool.filter((c) => !this.isBlockedByKept(c.id, [c.isrc, ...(c.isrcs ?? [])]));
      if (this.queue.length > 1) {
        const front = this.queue[0];
        const rest = this.queue.slice(1).filter((c) => !c.isOrigin && !this.isBlockedByKept(c.id, [c.isrc, ...(c.isrcs ?? [])]));
        this.queue = [front, ...rest];
        this.fillQueue();
        this.emit();
      }
    }
  }

  /** 가수 축 Spotify 보충: /api/search?q=artist:"가수명"&lang=ko (최대 2페이지), 가수 ID 일치 + 필터 적용 */
  private async spotifySingerItems(p: PersonState): Promise<QItem[]> {
    const raw = await spotifyArtistTracks(p.name, 2);
    const { artistId, tracks } = filterSingerSpotifyTracks(raw, p.name, {
      spotifyArtistId: p.spotifyArtistId,
      knownIsrc: p.knownIsrc,
    });
    if (artistId) p.spotifyArtistId = artistId;
    const out: QItem[] = [];
    for (const t of tracks) {
      if (this.titles.has(normalizeTitle(t.name))) continue;
      if (this.isBlockedBySeen(p, `sp:${t.id}`) || this.isBlockedByKept(`sp:${t.id}`, [t.isrc ?? undefined])) continue;
      out.push({
        kind: "recording",
        id: `sp:${t.id}`,
        title: t.name,
        disambiguation: "",
        roles: [PERFORMER_ROLE],
        spTrack: t,
      });
    }
    return out;
  }

  /** Spotify 곡으로 바로 만드는 카드 (id = sp:{spotifyId}) */
  private makeSpotifyCard(p: PersonState, it: QItem, t: SpotifyTrack): DeckCard {
    const artist = t.artists.map((a) => a.name).join(", ");
    const primaryArtist =
      p.performer && p.spotifyArtistId && t.artists[0]?.id === p.spotifyArtistId
        ? p.personId
        : (t.artists[0]?.id ?? artist);
    const artistIds = t.artists.map((a) =>
      p.performer && p.spotifyArtistId && a.id === p.spotifyArtistId ? p.personId : `sp-artist:${a.id}`,
    );
    return {
      id: `sp:${t.id}`,
      title: t.name,
      artist,
      primaryArtist,
      isrc: t.isrc ?? undefined,
      isrcs: t.isrc ? [t.isrc] : undefined,
      cover: t.album.image ?? undefined,
      via: [this.via(p, it)],
      credits: [],
      features: t.isrc ? undefined : null,
      lengthMs: t.duration_ms || null,
      artistNames: t.artists.map((a) => a.name),
      artistCount: t.artists.length,
      artistIds,
      spotifyArtistIds: t.artists.map((a) => a.id),
    };
  }

  /** 비중 비례로 인물 ROUND_PEOPLE명을 뽑아 후보를 조금씩 모은다 */
  private async round(opts: { low: true; signal: AbortSignal }) {
    const origin = this.origin_;
    if (!origin) return;
    // 집중 중이면 그 인물만 (후보가 남은 경우)
    const f = this.focusedLive();
    let live = f ? [f] : [...this.people.values()].filter((p) => !p.exhausted && !p.failed);
    // 시작 곡 크레딧 0명이고 Genius로 연결된 사람이 있으면 첫 회차는 그 사람들 곡부터
    if (!f && this.firstFrom.size) {
      const first = live.filter((p) => this.firstFrom.has(p.personId));
      this.firstFrom.clear();
      if (first.length) live = first;
    }
    if (!live.length) {
      if ([...this.people.values()].every((p) => p.exhausted)) this.exhausted = true;
      return;
    }
    // 비중 비례 비복원 추출. 새로 읽는 크레딧은 회차당 CREDITS_PER_ROUND명까지 (첫 카드를 빨리)
    const chosen: PersonState[] = [];
    const cand = [...live];
    let reads = 0;
    const maxReads =
      this.origin_ && this.pendingShare() >= DECK.WAIT_SHARE && this.served > 0
        ? DECK.CREDITS_PER_ROUND_RUSH
        : DECK.CREDITS_PER_ROUND;
    while (chosen.length < DECK.ROUND_PEOPLE && cand.length) {
      const p = weightedPick(cand, (x) => this.effWeight(x))!;
      cand.splice(cand.indexOf(p), 1);
      if (!p.queue) {
        if (reads >= maxReads) continue;
        reads++;
      }
      chosen.push(p);
    }

    const toRead = chosen.filter((p) => !p.queue);
    this.progress = { phase: "collect", done: 0, total: toRead.length + 1 };
    this.emit();
    const step = (extraTotal = 0) => {
      this.progress = { phase: "collect", done: this.progress.done + 1, total: this.progress.total + extraTotal };
      this.emit();
    };

    let mb503InRound = false;

    // 1) 크레딧 읽기
    for (const p of toRead) {
      if (p.personId.startsWith("sp-artist:")) {
        try {
          p.queue = await this.spotifySingerItems(p);
          if (!p.queue.length) p.exhausted = true;
        } catch (e) {
          if (opts.signal.aborted) throw new AbortedError();
          if (isTransientLookupError(e)) this.markPersonFailed(p);
          else p.exhausted = true;
        }
        step();
        continue;
      }
      let mbErr: unknown = null;
      let built: QItem[] | null = null;
      try {
        const fromIdx = await this.idxQueue(p);
        if (fromIdx) {
          built = fromIdx;
        } else {
          const items = (
            await getArtistCredits(p.personId, {
              ...opts,
              includePerformer: !!p.performer,
            })
          ).items;
          const fresh = items.filter((it) => {
            if (this.titles.has(normalizeTitle(it.title))) return false;
            if (it.kind === "work" && origin.workIds.includes(it.id)) return false;
            if (it.kind === "recording") {
              if (isBackingTrack(it.title, it.disambiguation)) return false;
              if (this.isBlockedBySeen(p, it.id) || this.isBlockedByKept(it.id)) return false;
            }
            return true;
          });
          const same = fresh.filter((it) => it.roles.includes(p.role));
          // 나머지는 핵심 역할(작곡·작사·편곡·프로듀서)로 참여한 곡만 (리믹서·보컬 디렉터·악기 등 제외)
          const rest = fresh.filter((it) => !it.roles.includes(p.role) && it.roles.some(isCoreRole));
          built = [...spread(same, DECK.PERSON_QUEUE_SAME_ROLE), ...spread(rest, DECK.PERSON_QUEUE_OTHER)];
        }
      } catch (e) {
        if (opts.signal.aborted) throw new AbortedError();
        mbErr = e;
        if (e instanceof MbError && e.status === 503) mb503InRound = true;
      }

      // 가수 축 보충: MusicBrainz 후보가 3곡 미만이거나 MusicBrainz가 실패했으면 Spotify 검색으로 보충
      if (p.performer && (!built || built.length < DECK.SINGER_MIN_CANDIDATES)) {
        try {
          const spItems = await this.spotifySingerItems(p);
          const base = built ?? [];
          const haveTitles = new Set(base.map((it) => normalizeTitle(it.title)));
          for (const sp of spItems) {
            const k = normalizeTitle(sp.title);
            if (!haveTitles.has(k)) {
              haveTitles.add(k);
              base.push(sp);
            }
          }
          if (base.length > 0 || !mbErr) built = base;
        } catch (spErr) {
          if (opts.signal.aborted) throw new AbortedError();
          if (!built && isTransientLookupError(spErr)) mbErr = mbErr ?? spErr;
        }
      }

      if (built) {
        p.queue = built;
        if (!p.queue.length) p.exhausted = true;
      } else if (isTransientLookupError(mbErr)) {
        this.markPersonFailed(p);
      } else {
        p.exhausted = true;
      }
      step();
    }

    // 2) 뽑힌 인물마다 ROUND_PER_PERSON곡씩 꺼낸다
    const picked: Array<{ p: PersonState; it: QItem }> = [];
    for (const p of chosen) {
      if (!p.queue || p.exhausted || p.failed) continue;
      let n = 0;
      while (n < DECK.ROUND_PER_PERSON && p.queue.length) {
        const it = p.queue.shift()!;
        if (it.viaIdx && !it.rep) {
          // 색인 항목: 작품 조각에서 제목·대표 녹음을 채운다 (없으면 건너뜀)
          const w = await getIdxWork(it.id);
          if (opts.signal.aborted) throw new AbortedError();
          if (!w?.r?.i) continue;
          it.title = w.t;
          it.rep = w.r;
          it.credits = w.c;
          if (w.r.id === origin.id || origin.workIds.includes(it.id)) continue;
          if (this.isBlockedBySeen(p, w.r.id) || this.isBlockedByKept(w.r.id, [w.r.i, ...(w.r.is ?? [])])) continue;
        }
        const key = normalizeTitle(it.title);
        if (this.titles.has(key)) {
          this.addVia(key, p, it);
          continue;
        }
        if (it.kind === "work" && origin.workIds.includes(it.id)) continue; // 시작 곡과 같은 작품
        if (it.kind === "recording" && !it.spTrack) {
          if (isBackingTrack(it.title, it.disambiguation)) continue;
          if (this.isBlockedBySeen(p, it.id) || this.isBlockedByKept(it.id)) continue;
        }
        if (it.spTrack && (this.isBlockedBySeen(p, it.id) || this.isBlockedByKept(it.id, [it.spTrack.isrc ?? undefined]))) continue;
        picked.push({ p, it });
        n++;
      }
      if (!p.queue.length) p.exhausted = true;
    }
    if (!picked.length) {
      if ([...this.people.values()].every((p) => p.exhausted)) this.exhausted = true;
      return;
    }

    // 3) 작품 → 대표 녹음, Spotify 곡 → ISRC로 MusicBrainz 녹음 확인 (없거나 503이면 Spotify 카드)
    const idxRecs = new Map<string, BatchRecording>();
    const spFallbackRecs = new Map<string, { rec: BatchRecording; cover?: string }>();
    const recIds = new Map<{ p: PersonState; it: QItem }, string>();
    const directSpCards: Array<{ p: PersonState; it: QItem; t: SpotifyTrack }> = [];

    for (const x of picked) {
      const r = x.it.rep;
      if (!r) continue;
      idxRecs.set(r.id, {
        id: r.id,
        title: r.t,
        artist: r.a,
        artistIds: [],
        disambiguation: "",
        length: r.l ? r.l * 1000 : null,
        firstReleaseDate: r.y ? String(r.y) : "",
        isrcs: [...new Set([...(r.is ?? []), ...(r.i ? [r.i] : [])])],
        video: false,
      });
      recIds.set(x, r.id);
    }

    const spPicked = picked.filter((x) => !!x.it.spTrack);
    const works = picked.filter((x) => x.it.kind === "work" && !x.it.rep);
    if (works.length + spPicked.length) step(works.length + spPicked.length);

    for (const x of picked) {
      if (x.it.kind === "recording" && !x.it.spTrack) recIds.set(x, x.it.id);
    }

    for (const x of spPicked) {
      const t = x.it.spTrack!;
      if (t.isrc && !mb503InRound) {
        try {
          const mbRec = await findRecordingByIsrc(t.isrc, opts);
          if (opts.signal.aborted) throw new AbortedError();
          if (mbRec) {
            if (mbRec.id === origin.id || this.isBlockedBySeen(x.p, mbRec.id) || this.isBlockedByKept(mbRec.id, [...mbRec.isrcs, t.isrc])) {
              step();
              continue;
            }
            spFallbackRecs.set(mbRec.id, {
              rec: {
                ...mbRec,
                artistNames: t.artists.map((a) => a.name),
              },
              cover: t.album.image ?? undefined,
            });
            recIds.set(x, mbRec.id);
            step();
            continue;
          }
        } catch (e) {
          if (opts.signal.aborted) throw new AbortedError();
          if (e instanceof MbError && e.status === 503) mb503InRound = true;
        }
      }
      directSpCards.push({ p: x.p, it: x.it, t });
      step();
    }

    for (const x of works) {
      try {
        const rep = await resolveWorkToRecording(x.it.id, opts);
        if (rep) recIds.set(x, rep.id);
      } catch (e) {
        if (opts.signal.aborted) throw new AbortedError();
        if (isTransientLookupError(e)) {
          x.p.queue = [x.it, ...(x.p.queue ?? [])];
          this.markPersonFailed(x.p);
        }
      }
      step();
    }

    // 4) 녹음 묶음 조회 (rid 검색 1회). 색인 항목은 건너뜀
    const toLookup = [...recIds.values()].filter((id) => !idxRecs.has(id));
    let recs: Map<string, BatchRecording>;
    let lookupErr: unknown = null;
    try {
      recs = toLookup.length ? await lookupRecordings(toLookup, opts) : new Map();
    } catch (e) {
      if (opts.signal.aborted) throw new AbortedError();
      lookupErr = e;
      recs = new Map();
    }
    for (const [id, r] of idxRecs) recs.set(id, r);
    for (const [id, fb] of spFallbackRecs) if (!recs.has(id)) recs.set(id, fb.rec);
    if (lookupErr && isTransientLookupError(lookupErr)) {
      for (const [x, id] of recIds) {
        if (!recs.has(id)) {
          x.p.queue = [x.it, ...(x.p.queue ?? [])];
          this.markPersonFailed(x.p);
        }
      }
    }
    if (opts.signal.aborted) throw new AbortedError();
    this.progress = { ...this.progress, done: this.progress.total };

    for (const [x, id] of recIds) {
      const r = recs.get(id);
      if (!r || r.video || r.id === origin.id) continue;
      if (this.isBlockedBySeen(x.p, r.id) || this.isBlockedByKept(r.id, r.isrcs)) continue;
      if (isBackingTrack(r.title, r.disambiguation)) continue;
      // 노래가 아닌 트랙(60초 미만, 홍보·부틀렉만, Spokenword 등)과 아직 발매 전인 녹음은 카드로 만들지 않는다
      if (isNonSong(nonSongInput(r)) || isUnreleased(r.firstReleaseDate)) continue;
      const key = normalizeTitle(x.it.title);
      const rkey = normalizeTitle(r.title) || key;
      if (this.titles.has(rkey) || this.titles.has(key)) {
        this.addVia(rkey, x.p, x.it);
        continue;
      }
      this.titles.add(rkey);
      this.titles.add(key);
      console.info(idxRecs.has(id) ? "[idx] index hit" : "[idx] api fallback", `${r.title} - ${r.artist} (${x.p.name})`);
      const card: DeckCard = {
        id: r.id,
        title: r.title,
        artist: r.artist,
        primaryArtist: r.artistIds[0] ?? r.artist,
        isrc: r.isrcs[0],
        isrcs: r.isrcs,
        releaseGroupId: r.releaseGroupId,
        cover: spFallbackRecs.get(id)?.cover,
        via: [this.via(x.p, x.it)],
        features: r.isrcs[0] ? undefined : null,
        workId: x.it.kind === "work" ? x.it.id : undefined,
        idxCredits: x.it.credits,
        lengthMs: r.length,
        yt: x.it.rep?.yt,
        artistNames: r.artistNames,
        artistCount: x.it.rep?.n,
        artistIds: r.artistIds.length ? r.artistIds : undefined,
      };
      x.p.madeCards++;
      this.pool.push(card);
      this.loadFeatures(card);
      this.quickPreview(card);
    }

    for (const { p, it, t } of directSpCards) {
      if (this.isBlockedBySeen(p, `sp:${t.id}`) || this.isBlockedByKept(`sp:${t.id}`, [t.isrc ?? undefined])) continue;
      const key = normalizeTitle(t.name);
      if (this.titles.has(key)) {
        this.addVia(key, p, it);
        continue;
      }
      this.titles.add(key);
      console.info("[spotify] card fallback", `${t.name} - ${t.artists.map((a) => a.name).join(", ")} (${p.name})`);
      const card = this.makeSpotifyCard(p, it, t);
      p.madeCards++;
      this.pool.push(card);
      this.loadFeatures(card);
      this.quickPreview(card);
    }
  }

  /**
   * 색인에서 인물의 후보 대기열을 만든다. 색인에 없거나 조회 대상이 아니면 null (→ API 경로).
   * 작품 제목은 뽑을 때 작품 조각에서 채우므로 여기서는 작품 ID·역할만 쓴다.
   */
  private async idxQueue(p: PersonState): Promise<QItem[] | null> {
    if (!idxEligible(p)) {
      console.info("[idx] api fallback", p.name, p.performer ? "(performer axis)" : "(no work credit role, e.g. producer only)");
      return null;
    }
    const person = await getIdxPerson(p.personId);
    const items: QItem[] = [];
    for (const [wid, code] of person?.w ?? []) {
      const roles = IDX_ROLES[code];
      if (roles) items.push({ kind: "work", id: wid, title: "", disambiguation: "", roles, viaIdx: true });
    }
    if (!items.length) {
      console.info("[idx] api fallback", p.name, person ? "(no usable work in index)" : "(person not in index)");
      return null;
    }
    console.info("[idx] index hit", p.name, `${items.length} works`);
    const same = items.filter((it) => it.roles.includes(p.role));
    const rest = items.filter((it) => !it.roles.includes(p.role));
    return [...spread(same, DECK.PERSON_QUEUE_SAME_ROLE), ...spread(rest, DECK.PERSON_QUEUE_OTHER)];
  }

  private via(p: PersonState, it: PersonItem): Via {
    return {
      personId: p.personId,
      name: p.name,
      disambiguation: p.disambiguation,
      originRole: p.role,
      role: it.roles.includes(p.role) ? p.role : it.roles[0] ?? p.role,
      fromTitle: p.fromTitle,
    };
  }

  /** 같은 제목이 이미 대기열·후보에 있으면 이유(인물)만 더한다 */
  private addVia(key: string, p: PersonState, it: PersonItem) {
    const c = [...this.queue, ...this.pool].find((x) => normalizeTitle(x.title) === key);
    if (c && !c.via.some((v) => v.personId === p.personId)) {
      c.via.push(this.via(p, it));
      if (!c.isOrigin) p.madeCards++;
    }
  }

  private loadFeatures(card: DeckCard) {
    if (!card.isrc) return;
    getFeatures(card.isrc).then(
      (f) => {
        card.features = f;
        this.fillQueue();
        this.emit();
      },
      () => {
        card.features = null;
        this.emit();
      },
    );
  }

  /** 가수 축으로 데려온 카드(이유가 "X가 부른 다른 곡"): 후보가 전부 그 가수 곡이라 '같은 가수' 규칙을 적용하지 않는다 */
  private isPerformerCard(c: DeckCard): boolean {
    return c.via[0]?.role === PERFORMER_ROLE;
  }

  private artistOk(c: DeckCard): boolean {
    if (this.isPerformerCard(c)) return true;
    return !this.recentArtists.includes(c.primaryArtist);
  }

  private take(c: DeckCard, contrast = false) {
    this.pool = this.pool.filter((x) => x !== c);
    c.contrast = contrast;
    this.queue.push(c);
    this.served++;
    if (!this.isPerformerCard(c)) this.recentArtists = [...this.recentArtists, c.primaryArtist].slice(-(DECK.ARTIST_WINDOW - 1));
  }

  /** 소리 방향 기준으로 후보 정렬 (소리 데이터를 아직 불러오는 중인 곡은 뒤로, 소리 데이터가 없는 곡은 중립 점수로 섞음) */
  private byMode(list: DeckCard[]): DeckCard[] {
    const base = this.origin_?.features;
    const fallbackScore =
      this.mode === "energetic" ? 0.75 : this.mode === "calm" ? -0.3 : this.mode === "new" ? 0.35 : 0.6;
    const scoreOf = (c: DeckCard): number | null => {
      const s = modeScore(this.mode, base, c.features);
      if (s != null) return s;
      if (c.features === null && base) return fallbackScore;
      return null;
    };
    return [...list].sort((a, b) => {
      // 미리듣기가 확인된 카드를 앞에, 아직 모르는 카드는 가운데, 없는 카드는 뒤로 (빼지는 않는다)
      const tier = (c: DeckCard) => (c.preview ? 0 : c.preview === undefined ? 1 : 2);
      const ta = tier(a) - tier(b);
      if (ta) return ta;
      const sa = scoreOf(a);
      const sb = scoreOf(b);
      if (sa == null && sb == null) return 0;
      if (sa == null) return 1;
      if (sb == null) return -1;
      return sb - sa;
    });
  }

  /**
   * 후보 → 화면 대기열. QUEUE_MIN장까지 채운다.
   * - CONTRAST_EVERY장마다 '같은 사람, 다른 분위기' (같은 인물 후보 중 소리 차이가 가장 큰 곡)
   * - 그 밖에는 비중 비례로 인물을 뽑고, 그 인물 후보 중 소리 방향 기준 1위
   * relax: 더 모을 후보가 없을 때는 같은 가수 규칙을 풀어 남은 후보를 보여 준다.
   */
  private fillQueue(relax = false) {
    const base = this.origin_?.features;
    while (this.queue.length < DECK.QUEUE_MIN && this.cands().length) {
      const position = this.served + 1;
      if (position % DECK.CONTRAST_EVERY === 0) this.contrastDebt = Math.max(this.contrastDebt, 1);
      // 신나게·잔잔하게로 정한 동안에는 '다른 분위기' 카드를 끼우지 않는다 (방향이 흐려지지 않도록)
      if (base && this.contrastDebt > 0 && !this.focusId && (this.mode === "similar" || this.mode === "new")) {
        const lastVia = this.queue[this.queue.length - 1]?.via[0]?.personId;
        const scored = this.pool
          .filter((c) => c.features && this.artistOk(c) && simLevel(base, c.features) !== "매우 비슷")
          // 소리 차이 × 데려온 인물 비중: 비중이 낮아진(넘긴) 인물의 곡은 덜 나온다
          .map((c) => {
            const p = this.people.get(c.via[0]?.personId ?? "");
            return { c, d: (1 - similarity(base, c.features!)) * (p ? this.effWeight(p) : WEIGHT.MIN) };
          })
          .sort(
            (a, b) =>
              Number(b.c.via[0]?.personId === lastVia) - Number(a.c.via[0]?.personId === lastVia) || b.d - a.d,
          );
        if (scored[0]) {
          this.take(scored[0].c, true);
          this.contrastDebt = 0;
          continue;
        }
        if (!relax && this.queue.length > 0 && this.pool.some((c) => c.features === undefined)) break;
      }

      // 비중이 큰 인물의 후보가 아직 없으면, 보여 줄 추천 카드가 남아 있는 동안 기다린다
      const recInQueue = this.queue.filter((c) => !c.isOrigin).length;
      if (!relax && !this.exhausted && recInQueue >= 1 && this.pendingShare() >= DECK.WAIT_SHARE) break;
      const usable = this.cands().filter((c) => this.artistOk(c));
      let chosen: DeckCard | undefined;
      if (usable.length) {
        // 비슷한 분위기가 아닌 방향은 후보 전체에서 방향에 맞는 위쪽 절반 안에서만 고른다 (사람 안에서만 정렬하면 방향이 안 느껴진다)
        let from = usable;
        if (this.mode !== "similar" && base && usable.length > 2) {
          const ranked = this.byMode(usable);
          from = ranked.slice(0, Math.max(2, Math.ceil(ranked.length / 2)));
        }
        // 후보가 있는 인물 중 비중 비례로 한 명
        const ids = [...new Set(from.map((c) => c.via[0].personId))];
        const pid = weightedPick(ids, (id) => {
          const p = this.people.get(id);
          return p ? this.effWeight(p) : WEIGHT.MIN;
        });
        chosen = this.byMode(from.filter((c) => c.via[0].personId === pid))[0];
      }
      // 보여 줄 카드가 하나도 없거나 후보가 가득 찼으면 같은 가수 규칙을 푼다 (멈춤 방지)
      if (!chosen && (relax || this.exhausted || this.queue.length === 0 || this.pool.length >= DECK.POOL_MAX))
        chosen = this.byMode(this.cands())[0];
      if (!chosen) break;
      this.take(chosen);
    }
  }

  /** 곡 하나의 미리듣기 조회. 같은 곡은 한 번만 받고, 결과는 대기열·후보의 같은 id 카드에 모두 넣는다 */
  private fetchPreview(c: PreviewTarget): Promise<PreviewResult | null> {
    let p = this.previews.get(c.id);
    if (!p) {
      p = findMedia({
        isrc: c.isrc,
        isrcs: c.isrcs,
        title: c.title,
        artist: c.artist,
        lengthMs: c.lengthMs,
        // 영문 별칭은 앞쪽 카드에서 다른 방법이 모두 실패했을 때만 (MusicBrainz 1회, 캐시. Spotify 카드는 건너뜀)
        aliases: isSpotifyCardId(c.id) ? undefined : () => getEnglishAliases({ workId: c.workId, recordingId: c.id }, { low: true }),
        // 가수 별칭: artistNames + 필요 시 MusicBrainz artist aliases (한영 표기 검증용)
        artistAliases: async () => {
          const base = [...(c.artistNames ?? [])];
          if (!isSpotifyCardId(c.id) && c.artistIds?.length) {
            base.push(...(await getArtistAliases(c.artistIds, { low: true })));
          }
          return [...new Set(base)];
        },
      })
        .catch((): MediaResult => ({ preview: null }))
        .then((m) => {
          for (const x of [...this.queue, ...this.pool]) {
            if (x.id !== c.id) continue;
            x.preview = m.preview;
            if (m.cover) x.cover = m.cover;
          }
          this.emit();
          return m.preview;
        });
      this.previews.set(c.id, p);
    }
    return p;
  }

  /** 대기열 뒤쪽 후보의 미리듣기 유무를 값싸게(Deezer ISRC 1회) 확인한다. 있으면 앞쪽에 오도록 정렬에 쓴다 */
  private quickChecked = new Set<string>();
  private quickPreview(card: DeckCard) {
    if (!card.isrc || card.preview !== undefined || this.quickChecked.has(card.id)) return;
    this.quickChecked.add(card.id);
    void findMedia({ isrc: card.isrc, isrcs: card.isrcs, title: card.title, artist: card.artist, lengthMs: card.lengthMs, quick: true }).then((m) => {
      if (m.cover && !card.cover) card.cover = m.cover;
      if (m.preview && card.preview === undefined) card.preview = m.preview;
      this.fillQueue();
      this.emit();
    });
  }

  /** 앞쪽 카드 미리듣기 주소를 미리 받아 둔다 */
  private prefetch() {
    for (const c of this.queue.slice(0, DECK.PREFETCH)) {
      if (c.preview === undefined) void this.fetchPreview(c);
      void this.loadCredits(c);
      this.loadGenius(c);
    }
  }

  /** Genius 크레딧: 지금 카드와 다음 카드 1장만 (prefetch 범위). 결과는 중계 서버 쪽 캐시(TwoLevelCache)에도 남는다 */
  private geniusLoading = new Set<string>();
  private loadGenius(card: DeckCard) {
    if (card.genius !== undefined || this.geniusLoading.has(card.id)) return;
    this.geniusLoading.add(card.id);
    geniusCredits({ title: card.title, artist: card.artist, isrc: card.isrc })
      .then(
        (g) => g,
        () => null, // 중계 서버 실패: Genius 없이 MusicBrainz 크레딧만
      )
      .then((g) => {
        this.geniusLoading.delete(card.id);
        for (const x of [...this.queue, ...this.pool]) if (x.id === card.id) x.genius = g;
        card.genius = g;
        this.emit();
      });
  }

  /** 색인 카드의 크레딧 인물 이름을 채운다 (앞쪽 카드만: 인물 조각 파일을 받아야 하므로) */
  private loadingCredits = new Set<string>();
  private async loadCredits(card: DeckCard) {
    if (card.credits || !card.idxCredits || this.loadingCredits.has(card.id)) return;
    this.loadingCredits.add(card.id);
    const out: CardPerson[] = [];
    for (const [pid, code] of card.idxCredits) {
      const roles = IDX_ROLES[code];
      if (!roles || out.length >= DECK.MAX_PEOPLE) continue;
      const p = await getIdxPerson(pid);
      if (!p || isSpecialPurpose(p)) continue;
      out.push({ personId: pid, name: p.n, disambiguation: p.d, role: IDX_ROLE_LABEL[code], roles });
    }
    card.credits = out;
    this.emit();
  }

  /** 카드의 '이 곡을 만든 사람'을 눌러 그 사람으로 파기 (대기열에 없던 사람이면 합류시킨 뒤 집중) */
  digPerson(p: CardPerson, fromTitle?: string) {
    if (!this.people.has(p.personId)) {
      this.people.set(p.personId, {
        personId: p.personId,
        name: p.name,
        disambiguation: p.disambiguation,
        role: p.roles[0] ?? p.role,
        roles: p.roles,
        weight: WEIGHT.KEEP,
        fromTitle,
        exhausted: false,
        madeCards: 0,
        priorSeenCount: 0,
      });
      this.exhausted = false;
    }
    this.focus(p.personId);
  }

  /**
   * 카드의 가수를 눌러 가수 축으로 파기: 그 가수가 부른 다른 곡. 사용자가 직접 고른 경우에만 쓴다.
   * index: 가수 칩 순서 (artist-credit 순서), name: 칩에 보인 이름
   */
  async digSinger(card: DeckCard, index = 0, name?: string) {
    const ctl = this.ctl;
    if (!ctl) return;
    const isId = (x?: string) => !!x && (/^[0-9a-f]{8}-[0-9a-f]{4}-/.test(x) || x.startsWith("sp-artist:"));
    let id = card.artistIds?.[index] ?? (index === 0 && isId(card.primaryArtist) ? card.primaryArtist : undefined);
    if (!id && isSpotifyCardId(card.id)) {
      const spAid = card.spotifyArtistIds?.[index];
      if (spAid) id = `sp-artist:${spAid}`;
    }
    if (!id && !isSpotifyCardId(card.id)) {
      try {
        // 색인 카드는 가수 ID가 없어 이때만 녹음을 한 번 조회한다
        id = (await getRecordingLite(card.id, { low: true, signal: ctl.signal })).artistIds[index];
      } catch {
        return;
      }
    }
    if (!id || ctl.signal.aborted) return;
    if (!this.people.has(id)) {
      this.people.set(id, {
        personId: id,
        name: name ?? card.artist,
        role: PERFORMER_ROLE,
        roles: [PERFORMER_ROLE],
        performer: true,
        weight: WEIGHT.PERFORMER,
        fromTitle: card.title,
        exhausted: false,
        madeCards: 0,
        priorSeenCount: 0,
        knownIsrc: card.isrc,
        spotifyArtistId: card.spotifyArtistIds?.[index],
      });
      this.exhausted = false;
    }
    this.focus(id);
  }

  /** 재생 버튼·넘길 때 쓰는 미리듣기 조회 (미리 받는 중이면 그 결과를 기다린다) */
  ensurePreview(card: PreviewTarget): Promise<PreviewResult | null> {
    return this.fetchPreview(card);
  }
}
