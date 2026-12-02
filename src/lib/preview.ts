import { artistMatches, baseTitle, matchesRecording } from "./filters";
import { normalizeTitle } from "./mb/api";

/** 찾는 녹음: 결과의 버전 표기·길이를 이것과 비교한다 */
export interface WantRecording {
  title: string;
  /** MusicBrainz 녹음 길이 (ms). 모르면 길이 검사를 건너뛴다 */
  lengthMs?: number | null;
  disambiguation?: string;
}

/** 결과 제목 본문이 맞는지: 버전 표기를 지운 제목끼리 비교 (같거나 한쪽이 다른 쪽을 포함) */
function baseKey(t: string): string {
  return normalizeTitle(baseTitle(t));
}

/**
 * 미리듣기 찾기.
 * 1) ISRC가 있으면 Deezer JSONP (CORS 없음). 미리듣기 URL은 만료되므로 저장하지 않고 재생할 때마다 새로 받는다.
 * 2) 없거나 실패하면 iTunes Search (KR → US).
 */

export interface PreviewResult {
  source: "deezer" | "itunes";
  url: string;
  /** 원본 서비스 곡 페이지 */
  link: string;
  /** 앨범 커버 (Deezer album.cover_medium/cover_big, 2026-11-19 응답 확인) */
  cover?: string;
}

/** 2026-11-19·11-30 응답 확인: title(버전 포함), title_short, title_version, duration(초) */
interface DeezerTrack {
  id?: number;
  title?: string;
  title_short?: string;
  title_version?: string;
  duration?: number;
  preview?: string;
  link?: string;
  album?: { cover_medium?: string; cover_big?: string };
  error?: { type: string; message: string; code: number };
}

let jsonpSeq = 0;

function jsonp<T>(url: string, timeoutMs = 8000): Promise<T> {
  return new Promise((resolve, reject) => {
    const name = `__dbdig_dz_${Date.now().toString(36)}_${(jsonpSeq++).toString(36)}`;
    const w = window as unknown as Record<string, unknown>;
    const script = document.createElement("script");
    const cleanup = () => {
      clearTimeout(timer);
      script.remove();
      // 늦게 도착한 응답이 오류를 내지 않도록 빈 함수로 남겨 둔다
      w[name] = () => undefined;
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("JSONP timeout"));
    }, timeoutMs);
    w[name] = (data: T) => {
      cleanup();
      resolve(data);
    };
    script.src = `${url}${url.includes("?") ? "&" : "?"}output=jsonp&callback=${name}`;
    script.async = true;
    script.onerror = () => {
      cleanup();
      reject(new Error("JSONP load error"));
    };
    document.head.appendChild(script);
  });
}

/** Deezer 결과의 전체 제목 (버전 표기 포함) */
function deezerFullTitle(t: { title?: string; title_short?: string; title_version?: string }): string {
  return [t.title || t.title_short || "", t.title_version || ""].join(" ").trim();
}

/**
 * Deezer ISRC 조회. 2026-11-27 확인: 곡은 있는데 preview가 ""인 경우가 있다(밤편지 KRA381700611: readable false). 그때도 커버는 쓸 수 있다.
 * want를 주면 버전 표기·길이가 다른 결과는 미리듣기도 커버도 쓰지 않는다.
 * (ISRC 조회는 다른 언어 제목이 올 수 있어 제목 본문은 비교하지 않는다. 예: 아이와 나의 바다 → "My sea")
 */
async function fromDeezerFull(
  isrc: string,
  want?: WantRecording,
): Promise<{ preview: PreviewResult | null; cover?: string; title?: string }> {
  const t = await jsonp<DeezerTrack>(`https://api.deezer.com/track/isrc:${encodeURIComponent(isrc)}`);
  if (t.error) return { preview: null };
  if (want && !matchesRecording(want, { title: deezerFullTitle(t), lengthMs: t.duration ? t.duration * 1000 : null }))
    return { preview: null };
  const cover = t.album?.cover_big ?? t.album?.cover_medium;
  // 같은 녹음(ISRC)의 Deezer 제목: 한국 곡은 영어 제목("싫은 날" → "Bad Day")이 많아 iTunes·Deezer 검색 제목 후보로 쓴다
  const title = t.title_short || t.title;
  if (!t.preview) return { preview: null, cover, title };
  return {
    preview: { source: "deezer", url: t.preview, link: t.link ?? `https://www.deezer.com/track/${t.id}`, cover },
    cover,
    title,
  };
}

export interface ItunesResult {
  trackName?: string;
  artistName?: string;
  previewUrl?: string;
  trackViewUrl?: string;
  artworkUrl100?: string;
  /** 2026-11-30 응답 확인 */
  trackTimeMillis?: number;
}

async function itunesSearch(term: string, country: string): Promise<ItunesResult[]> {
  const sp = new URLSearchParams({ term, media: "music", entity: "song", limit: "5", country });
  const res = await fetch(`https://itunes.apple.com/search?${sp.toString()}`);
  if (!res.ok) return [];
  const j = (await res.json()) as { resultCount: number; results: ItunesResult[] };
  return j.results ?? [];
}

/**
 * 검색·비교에 쓸 제목들. "라차타 (LA chA TA)"처럼 "한글 (영문)" 형식이면 원제목과 괄호 안 제목, 괄호 앞 제목 모두.
 * 괄호 안이 버전 표기(Live, Remix 등)이거나 글자가 없으면 원제목만.
 */
export function titleVariants(title: string): string[] {
  const m = title.match(/^(.*?)\s*[([]\s*([^)\]]+?)\s*[)\]]\s*$/);
  const out = [title];
  if (m) {
    const [, before, inside] = m;
    const versionLike = /(^|[^\p{L}\p{N}])(ver\.?|version|remix|mix|edit|live|acoustic|inst\.?|instrumental|demo|feat\.?|ft\.?|mr)(?=$|[^\p{L}\p{N}])/iu.test(inside);
    if (!versionLike && /\p{L}/u.test(inside) && before.trim()) out.push(inside.trim(), before.trim());
  }
  return [...new Set(out.filter((t) => normalizeTitle(t)))];
}

/** 제목·버전·길이·가수가 모두 맞을 때만 채택(가수가 다르면 -1로 버림) */
export function itunesScore(
  r: ItunesResult,
  titles: string[],
  artist: string,
  want: WantRecording,
  artistAliases: string[] = [],
): number {
  if (!r.previewUrl || !r.trackName) return -1;
  // 원곡에 없는 Inst.·Karaoke·언어 버전 등이 붙었거나, 원곡의 버전 표기가 없거나, 길이가 다르면 버린다
  if (!matchesRecording(want, { title: r.trackName, lengthMs: r.trackTimeMillis })) return -1;
  if (!artistMatches(r.artistName ?? "", artist, artistAliases)) return -1;
  const got = baseKey(r.trackName);
  let s = -1;
  for (const title of titles) {
    const wantKey = baseKey(title);
    let t = -1;
    if (got === wantKey) t = 3;
    else if (wantKey && got && (got.includes(wantKey) || wantKey.includes(got))) t = 1;
    s = Math.max(s, t);
  }
  return s;
}

export function pickItunesResult(
  results: ItunesResult[],
  titles: string[],
  artist: string,
  want: WantRecording,
  artistAliases: string[] = [],
): ItunesResult | undefined {
  return results
    .map((r) => ({ r, s: itunesScore(r, titles, artist, want, artistAliases) }))
    .filter((x) => x.s >= 0)
    .sort((a, b) => b.s - a.s)[0]?.r;
}

/** iTunes artwork는 100px 주소의 크기 표기를 바꿔 600px로 받는다 */
function itunesCover(url?: string): string | undefined {
  return url ? url.replace(/\/\d+x\d+bb\.(jpg|png)$/, "/600x600bb.$1") : undefined;
}

/** KR → US 순서. 제목·버전·길이·가수가 모두 맞고 미리듣기가 있는 결과만 고른다 */
async function fromItunes(
  title: string,
  artist: string,
  want: WantRecording,
  getAliases?: () => Promise<string[]>,
): Promise<PreviewResult | null> {
  const titles = titleVariants(title);
  let aliasesLoaded = false;
  let aliases: string[] = [];
  const loadAliases = async () => {
    if (!aliasesLoaded && getAliases) {
      aliasesLoaded = true;
      aliases = await getAliases().catch(() => []);
    }
    return aliases;
  };
  for (const country of ["KR", "US"]) {
    // 원제목으로 먼저, 결과가 없거나 맞는 곡이 없으면 괄호 안·앞 제목으로도 (점수 비교는 모든 제목 허용)
    for (const t of titles) {
      const results = await itunesSearch(`${t} ${artist}`.trim(), country);
      let best = pickItunesResult(results, titles, artist, want, aliases);
      // 제목이 맞는 후보가 있었지만 가수 표기(한영·별칭) 때문에 걸러졌을 때만 MusicBrainz 가수 별칭 조회 후 재판정
      if (!best && !aliasesLoaded && getAliases && results.some((r) => r.previewUrl && r.trackName)) {
        const loaded = await loadAliases();
        if (loaded.length) best = pickItunesResult(results, titles, artist, want, loaded);
      }
      if (best)
        return {
          source: "itunes",
          url: best.previewUrl!,
          link: best.trackViewUrl ?? "",
          cover: itunesCover(best.artworkUrl100),
        };
    }
  }
  return null;
}

export interface DeezerSearchTrack {
  id?: number;
  title?: string;
  title_short?: string;
  title_version?: string;
  /** 초 */
  duration?: number;
  preview?: string;
  link?: string;
  artist?: { name?: string };
  album?: { cover_medium?: string; cover_big?: string };
}

export function pickDeezerSearchResult(
  tracks: DeezerSearchTrack[],
  title: string,
  artist: string,
  want: WantRecording,
  artistAliases: string[] = [],
): DeezerSearchTrack | undefined {
  const wants = titleVariants(title).map((t) => baseKey(t));
  return tracks.find((x) => {
    if (!x.preview) return false;
    if (!matchesRecording(want, { title: deezerFullTitle(x), lengthMs: x.duration ? x.duration * 1000 : null })) return false;
    const got = baseKey(x.title_short || x.title || "");
    if (!got || !wants.includes(got)) return false;
    return artistMatches(x.artist?.name ?? "", artist, artistAliases);
  });
}

/** Deezer 검색(JSONP). 제목·가수가 맞고 미리듣기가 있는 곡만. 가수·곡 지정 검색 → 일반 검색 순 */
async function fromDeezerSearch(
  title: string,
  artist: string,
  want: WantRecording,
  artistAliases: string[] = [],
): Promise<PreviewResult | null> {
  const queries = [`artist:"${artist}" track:"${title}"`, `${title} ${artist}`];
  for (const q of queries) {
    const r = await jsonp<{ data?: DeezerSearchTrack[] }>(`https://api.deezer.com/search?q=${encodeURIComponent(q)}&limit=5`);
    const hit = pickDeezerSearchResult(r.data ?? [], title, artist, want, artistAliases);
    if (hit)
      return {
        source: "deezer",
        url: hit.preview!,
        link: hit.link ?? `https://www.deezer.com/track/${hit.id}`,
        cover: hit.album?.cover_big ?? hit.album?.cover_medium,
      };
  }
  return null;
}

/** 한 녹음에서 Deezer로 시도할 ISRC 최대 개수 */
const ISRC_TRIES = 4;

export interface MediaResult {
  preview: PreviewResult | null;
  /** 앨범 커버: 미리듣기가 없어도 Deezer 곡 정보나 iTunes 결과에서 얻으면 채운다 */
  cover?: string;
}

/**
 * 미리듣기·커버 찾기. 순서:
 * 1) Deezer(ISRC)  2) iTunes(원제목, KR→US)  3) 영문 별칭으로 iTunes 재검색 (aliases를 주었을 때만, MusicBrainz 1회)
 * 4) Deezer 검색(가수·곡 지정, JSONP; 원제목과 별칭)
 * quick: 1)만 (대기열 뒤쪽 후보의 미리듣기 유무를 값싸게 확인할 때)
 * 끝까지 없으면 preview null (커버는 얻은 것이 있으면 함께 돌려준다)
 */
export async function findMedia(opts: {
  isrc?: string;
  /** 같은 녹음의 ISRC 목록 (이른 발매 순). 차례로 시도하고 앞쪽 ISRC의 앨범 커버를 우선한다 */
  isrcs?: string[];
  title: string;
  artist: string;
  /** MusicBrainz 녹음 길이 (ms). 결과 길이가 LENGTH_TOLERANCE_S 넘게 다르면 버린다 */
  lengthMs?: number | null;
  disambiguation?: string;
  quick?: boolean;
  /** 영문 별칭 제목 (필요할 때만 불린다) */
  aliases?: () => Promise<string[]>;
  /** 가수 별칭 (MusicBrainz artist aliases 등. 필요할 때만 불린다) */
  artistAliases?: string[] | (() => Promise<string[]>);
}): Promise<MediaResult> {
  let cover: string | undefined;
  // 결과는 이 녹음과 버전 표기·길이가 같은 것만 (표지도 마찬가지)
  const want: WantRecording = { title: opts.title, lengthMs: opts.lengthMs, disambiguation: opts.disambiguation };
  const done = (p: PreviewResult): MediaResult => ({ preview: p, cover: p.cover ?? cover });
  let cachedArtistAliases: string[] | null = Array.isArray(opts.artistAliases) ? opts.artistAliases : null;
  const getArtistAliasList = async (): Promise<string[]> => {
    if (cachedArtistAliases) return cachedArtistAliases;
    if (typeof opts.artistAliases === "function") {
      cachedArtistAliases = await opts.artistAliases().catch(() => []);
      return cachedArtistAliases;
    }
    cachedArtistAliases = [];
    return cachedArtistAliases;
  };
  const isrcs = [...new Set([...(opts.isrcs ?? []), ...(opts.isrc ? [opts.isrc] : [])])].slice(0, ISRC_TRIES);
  // ISRC로 확인한 같은 녹음의 다른 언어 제목 (2026-11-30 점검: 싫은 날·밤편지는 iTunes에 영어 제목으로만 있음)
  const isrcTitles: string[] = [];
  for (const isrc of isrcs) {
    try {
      const d = await fromDeezerFull(isrc, want);
      cover = cover ?? d.cover; // 앞쪽(이른 발매) ISRC의 앨범 커버가 우선
      if (d.title && normalizeTitle(d.title) !== normalizeTitle(opts.title)) isrcTitles.push(d.title);
      if (d.preview) return done({ ...d.preview, cover });
    } catch {
      /* 다음 ISRC·단계로 */
    }
  }
  if (opts.quick) return { preview: null, cover };
  for (const t of [opts.title, ...new Set(isrcTitles)]) {
    try {
      const it = await fromItunes(t, opts.artist, want, getArtistAliasList);
      if (it) return done(it);
    } catch {
      /* 다음 제목·단계로 */
    }
  }
  let names: string[] = [];
  if (opts.aliases) {
    try {
      names = (await opts.aliases()).filter((n) => normalizeTitle(n) && normalizeTitle(n) !== normalizeTitle(opts.title)).slice(0, 2);
    } catch {
      names = [];
    }
    for (const n of names) {
      try {
        const it = await fromItunes(n, opts.artist, want, getArtistAliasList);
        if (it) return done(it);
      } catch {
        /* 다음 별칭 */
      }
    }
  }
  const resolvedArtistAliases = await getArtistAliasList();
  for (const t of [...new Set([opts.title, ...isrcTitles, ...names])]) {
    try {
      const dz = await fromDeezerSearch(t, opts.artist, want, resolvedArtistAliases);
      if (dz) return done(dz);
    } catch {
      /* 다음 후보 */
    }
  }
  return { preview: null, cover };
}

export async function findPreview(opts: {
  isrc?: string;
  title: string;
  artist: string;
}): Promise<PreviewResult | null> {
  return (await findMedia(opts)).preview;
}


interface DeezerSearch {
  data?: Array<{ title_short?: string; title?: string; artist?: { name?: string }; rank?: number }>;
}

/**
 * Deezer 검색(인기순)으로 질의에 맞는 곡의 (제목, 가수) 후보를 얻는다. 가수 없이 제목만 넣은 검색 보조용.
 * 2026-11-19 응답 확인: data[].title_short, data[].artist.name, data[].rank
 */
export async function deezerSearchTop(q: string, n = 3): Promise<Array<{ title: string; artist: string }>> {
  try {
    const r = await jsonp<DeezerSearch>(`https://api.deezer.com/search?q=${encodeURIComponent(q)}&limit=${n}`);
    return (r.data ?? [])
      .filter((x) => x.artist?.name && (x.title_short || x.title))
      .map((x) => ({ title: (x.title_short || x.title)!, artist: x.artist!.name! }));
  } catch {
    return [];
  }
}

/** 앨범 커버만 필요할 때: Deezer(ISRC)만 본다 (iTunes 호출 한도를 아끼기 위해). want를 주면 버전 표기가 같은 결과의 커버만 */
export async function findCover(isrc: string, want?: WantRecording): Promise<string | null> {
  try {
    return (await fromDeezerFull(isrc, want)).cover ?? null;
  } catch {
    return null;
  }
}

/** YouTube 주소에서 영상 ID: watch?v=, youtu.be/, /embed/, /shorts/, music.youtube.com */
export function youtubeId(url: string): string | null {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^(www|m|music)\./, "");
    let id: string | null = null;
    if (host === "youtu.be") id = u.pathname.slice(1).split("/")[0];
    else if (host === "youtube.com" || host === "youtube-nocookie.com") {
      id = u.searchParams.get("v");
      const m = u.pathname.match(/^\/(embed|shorts|v|live)\/([^/?#]+)/);
      if (!id && m) id = m[2];
    }
    return id && /^[\w-]{11}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

/* ───────────── 공유 오디오 요소: 한 번에 한 곡만 재생 ───────────── */

/** blocked: 브라우저(휴대폰)가 사용자 동작 밖의 재생을 막음 → 탭해서 재생 */
export type PlayerState = { key: string | null; status: "idle" | "loading" | "playing" | "paused" | "blocked" };

let audio: HTMLAudioElement | null = null;
let state: PlayerState = { key: null, status: "idle" };
/** audio.src가 가리키는 곡의 key (다른 곡의 src를 되살려 재생하는 일을 막는다) */
let loadedKey: string | null = null;
/**
 * 재생 요청 번호. 새 재생·정지·'없음' 표시마다 올린다.
 * 요청이 비동기로 늦게 도착했을 때 번호가 달라졌으면(그 사이 다른 카드로 넘어감) 결과를 버린다.
 */
let seq = 0;
const listeners = new Set<(s: PlayerState) => void>();

export type AudioPlayListener = (key: string, playedMs: number, startedNewPlay: boolean) => void;
const playListeners = new Set<AudioPlayListener>();

/** 실제 audio 요소에서 재생된 시간(ms)과 재생 시작 횟수를 알린다 (프로필 수집용) */
export function subscribeAudioPlay(fn: AudioPlayListener): () => void {
  playListeners.add(fn);
  return () => {
    playListeners.delete(fn);
  };
}

/**
 * 미리듣기 실제 재생 구간 추적기 (단위 테스트 가능하도록 분리):
 * - 버퍼링 후 playing 이벤트가 다시 발생해도 이전 구간을 덮어쓰지 않고 먼저 누적(checkpoint)한다
 * - timeupdate로 마지막 미디어 위치를 기록해 ended·src 교체 시 currentTime이 0으로 튀어도 전체 길이를 보존한다
 * - 일시정지(pause), 카드 넘김(stop/playNow), 탭 숨김(checkpoint), 끝까지 재생(ended) 모두 누락 없이 반영한다
 */
export class AudioSegmentTracker {
  private segKey: string | null = null;
  private segStartMediaS = 0;
  private segLastMediaS = 0;
  private segStartWallMs = 0;
  private segCountedPlay = false;

  constructor(private onSegment: AudioPlayListener) {}

  startOrResume(key: string, mediaS: number, wallMs: number): void {
    // 이미 재생 중이던 구간이 있으면(중간 버퍼링 후 playing 재발생 등) 먼저 누적해 앞 구간이 증발하지 않게 한다
    if (this.segKey) {
      if (this.segKey === key) {
        this.checkpoint(mediaS, wallMs);
        return;
      }
      this.flush(mediaS, wallMs);
      this.segCountedPlay = false;
    }
    const safeMedia = Number.isFinite(mediaS) && mediaS >= 0 ? mediaS : 0;
    this.segKey = key;
    this.segStartMediaS = safeMedia;
    this.segLastMediaS = safeMedia;
    this.segStartWallMs = wallMs;
  }

  updateTime(key: string, mediaS: number): void {
    if (this.segKey === key && Number.isFinite(mediaS) && mediaS > this.segLastMediaS) {
      this.segLastMediaS = mediaS;
    }
  }

  /** 재생을 멈추지 않고 지금까지 들은 시간만 중간 정산 (탭 숨김·백그라운드 전환용) */
  checkpoint(mediaS: number, wallMs: number): number {
    if (!this.segKey) return 0;
    const key = this.segKey;
    const curS = Number.isFinite(mediaS) && mediaS >= 0 ? mediaS : 0;
    const endS = Math.max(curS, this.segLastMediaS);
    const mediaMs = Math.round((endS - this.segStartMediaS) * 1000);
    const wallElapsed = Math.max(0, Math.round(wallMs - this.segStartWallMs));
    const playedMs = Math.max(0, Math.min(35_000, mediaMs > 0 ? mediaMs : Math.min(wallElapsed, 30_000)));
    const isFirst = !this.segCountedPlay;

    this.segStartMediaS = endS;
    this.segLastMediaS = endS;
    this.segStartWallMs = wallMs;

    if (playedMs >= 200 || isFirst) {
      this.segCountedPlay = true;
      this.onSegment(key, playedMs, isFirst);
      return playedMs;
    }
    return 0;
  }

  /** 일시정지·카드 넘김·재생 완료 시 구간 종료 정산 */
  flush(mediaS: number, wallMs: number): number {
    const out = this.checkpoint(mediaS, wallMs);
    this.segKey = null;
    return out;
  }

  resetPlayCount(): void {
    this.segCountedPlay = false;
  }
}

const segTracker = new AudioSegmentTracker((key, playedMs, isFirst) => {
  playListeners.forEach((fn) => fn(key, playedMs, isFirst));
});

function flushAudioSegment(overrideMediaS?: number) {
  const mediaS = overrideMediaS ?? audio?.currentTime ?? 0;
  segTracker.flush(mediaS, performance.now());
}

function emit(next: PlayerState) {
  state = next;
  listeners.forEach((l) => l(state));
}

function getAudio(): HTMLAudioElement {
  if (!audio) {
    audio = new Audio();
    audio.preload = "none";
    audio.addEventListener("timeupdate", () => {
      if (state.key && audio) segTracker.updateTime(state.key, audio.currentTime);
    });
    audio.addEventListener("ended", () => {
      const endS = audio && Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (audio?.currentTime ?? 0);
      flushAudioSegment(endS);
      segTracker.resetPlayCount(); // 끝까지 듣고 다시 재생하면 새 재생 횟수로 센다
      if (state.key) emit({ key: state.key, status: "paused" });
    });
    audio.addEventListener("pause", () => {
      flushAudioSegment();
      if (state.status === "playing") emit({ key: state.key, status: "paused" });
    });
    audio.addEventListener("playing", () => {
      if (state.key) {
        segTracker.startOrResume(state.key, audio?.currentTime ?? 0, performance.now());
        emit({ key: state.key, status: "playing" });
      }
    });
  }
  return audio;
}

/** a.play() 실패 처리: 요청이 아직 최신일 때만 상태를 바꾼다. 브라우저가 막은 것이면 blocked */
function onPlayFail(key: string, my: number, e: unknown) {
  if (my !== seq) return;
  const blocked = e instanceof DOMException && e.name === "NotAllowedError";
  emit({ key, status: blocked ? "blocked" : "idle" });
}

export const player = {
  get state() {
    return state;
  },
  subscribe(fn: (s: PlayerState) => void) {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  },
  /** 미리듣기 주소를 받아서 재생. 받는 동안 loading, 그 사이 다른 곡 요청이 오면 결과를 버린다 */
  async play(key: string, resolve: () => Promise<PreviewResult | null>): Promise<PreviewResult | null> {
    const my = ++seq;
    const a = getAudio();
    flushAudioSegment();
    segTracker.resetPlayCount();
    a.pause(); // 이전 곡은 받는 동안에도 즉시 멈춘다
    emit({ key, status: "loading" });
    let p: PreviewResult | null = null;
    try {
      p = await resolve();
    } catch {
      p = null;
    }
    if (my !== seq) return p; // 그 사이 다른 곡을 눌렀거나 정지했다
    if (!p) {
      emit({ key, status: "idle" });
      return null;
    }
    a.src = p.url;
    loadedKey = key;
    try {
      await a.play();
    } catch (e) {
      onPlayFail(key, my, e);
      return null;
    }
    return p;
  },
  /**
   * 이미 받아 둔 미리듣기를 바로 재생 (await 없이 play()를 불러야 모바일 자동재생 제한을 피한다).
   * 스와이프·탭 이벤트 처리 안에서 부른다.
   */
  playNow(key: string, p: PreviewResult): void {
    const my = ++seq;
    const a = getAudio();
    flushAudioSegment();
    segTracker.resetPlayCount();
    a.pause();
    emit({ key, status: "loading" });
    a.src = p.url;
    loadedKey = key;
    a.play().catch((e) => onPlayFail(key, my, e));
  },
  /** 이 카드는 재생할 미리듣기가 없다: 이전 곡을 멈추고 이 카드만 선택된 상태로 둔다 */
  markNone(key: string) {
    seq++;
    flushAudioSegment();
    segTracker.resetPlayCount();
    audio?.pause();
    emit({ key, status: "idle" });
  },
  toggle(key: string) {
    const a = getAudio();
    // 받는 중이거나, 지금 src가 이 곡이 아니면 아무것도 하지 않는다 (이전 곡이 되살아나는 것 방지)
    if (state.key !== key || loadedKey !== key || state.status === "loading") return;
    if (a.paused) {
      const my = ++seq;
      a.play().catch((e) => onPlayFail(key, my, e));
    } else a.pause();
  },
  stop() {
    seq++;
    flushAudioSegment();
    segTracker.resetPlayCount();
    audio?.pause();
    emit({ key: null, status: "idle" });
  },
  /** 탭 숨김·화면 이탈 직전 현재 재생 중인 구간만 중간 정산 */
  checkpoint() {
    segTracker.checkpoint(audio?.currentTime ?? 0, performance.now());
  },
};
