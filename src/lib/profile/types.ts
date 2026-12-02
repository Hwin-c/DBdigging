import type { PathStep } from "../deck";

export interface ProfileMaker {
  /** MusicBrainz 인물 MBID 또는 "gn:이름" */
  id: string;
  name: string;
  roles: string[];
  geniusId?: number;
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
  releaseGroupId?: string | null;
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

export interface ProfileSettings {
  /** 이미 담은 곡도 디깅 추천 후보에 보여줄지 (기본 false = 숨김) */
  showKeptInDig?: boolean;
}

/** users/{uid} */
export interface ProfileUserDoc {
  name: string | null;
  photo: string | null;
  createdAt: number;
  lastSeenAt: number;
  totals: ProfileTotals;
  settings?: ProfileSettings;
  /** 중복 합치기 방지 식별자 목록 (익명 프로필·기존 디깅 노트 등) */
  mergedIds?: string[];
}

/** users/{uid}/songs/{songId} */
export interface ProfileSongDoc {
  id: string;
  title: string;
  artist: string;
  cover: string | null;
  releaseGroupId?: string | null;
  isrc: string | null;
  makers: ProfileMaker[];
  singers: ProfileSinger[];
  kept: boolean;
  keptAt: number | null;
  /** 좋아요 수 (처음 담기 = 1, "더 좋아요" 누를 때마다 +1, 안 담은 곡 = 0) */
  likes: number;
  /** 예전 브라우저 노트에서 합쳐져 재생 기록이 없던 곡 표시 */
  fromLegacyNote?: boolean;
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
  geniusId?: number;
  /** 조회한 인물 사진 주소 (null이면 사진 없음 확인 완료, undefined면 미조회) */
  image?: string | null;
  spotifyId?: string | null;
  spotifyUrl?: string | null;
  geniusUrl?: string | null;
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
  settings?: ProfileSettings;
  songs: Record<string, ProfileSongDoc>;
  people: Record<string, ProfilePersonDoc>;
  sessions: Record<string, ProfileSessionDoc>;
  mergedIds?: string[];
}
