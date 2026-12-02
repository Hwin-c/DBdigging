import type { PathStep } from "../deck";

export interface ProfileMaker {
  /** MusicBrainz 인물 MBID 또는 "gn:이름" */
  id: string;
  name: string;
  roles: string[];
}

export interface ProfileSinger {
  /** MusicBrainz 가수 MBID, "sp-artist:...", 또는 "sg:이름" */
  id: string;
  name: string;
}

export interface ProfileSongInput {
  /** MusicBrainz 녹음 MBID 또는 "sp:{spotifyId}" */
  id: string;
  title: string;
  artist: string;
  cover?: string | null;
  isrc?: string | null;
  makers: ProfileMaker[];
  singers: ProfileSinger[];
}

export interface ProfileTotals {
  songsSeen: number;
  kept: number;
  playMs: number;
  sessions: number;
}

/** users/{uid} */
export interface ProfileUserDoc {
  name: string | null;
  photo: string | null;
  createdAt: number;
  lastSeenAt: number;
  totals: ProfileTotals;
  /** 로그인 전 localStorage 데이터를 중복 합치지 않기 위한 식별자 목록 */
  mergedIds?: string[];
}

/** users/{uid}/songs/{songId} */
export interface ProfileSongDoc {
  id: string;
  title: string;
  artist: string;
  cover: string | null;
  isrc: string | null;
  makers: ProfileMaker[];
  singers: ProfileSinger[];
  kept: boolean;
  keptAt: number | null;
  playMs: number;
  plays: number;
  skips: number;
  lastAt: number;
}

/** users/{uid}/people/{personId} */
export interface ProfilePersonDoc {
  id: string;
  name: string;
  roles: string[];
  /** 담은 곡 중 이 사람이 참여한 곡 수 (in-degree, 같은 곡 중복 제외) */
  keptSongs: number;
  playMs: number;
  /** 집중 횟수 */
  focus: number;
  /** 집중 유지 시간 (ms, "가장 오래 집중한 사람" 계산용) */
  focusMs: number;
  digs: number;
  lastAt: number;
}

/** users/{uid}/sessions/{id} */
export interface ProfileSessionDoc {
  id: string;
  startSong: { id: string; title: string; artist: string; cover?: string | null };
  path: PathStep[];
  cards: number;
  kept: number;
  playMs: number;
  startedAt: number;
  endedAt: number;
}

/** 로컬·원격 공통 집계 상태 */
export interface ProfileState {
  mergeId: string;
  createdAt: number;
  lastSeenAt: number;
  totals: ProfileTotals;
  songs: Record<string, ProfileSongDoc>;
  people: Record<string, ProfilePersonDoc>;
  sessions: Record<string, ProfileSessionDoc>;
  mergedIds?: string[];
}
