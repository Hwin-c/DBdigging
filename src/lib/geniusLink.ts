/**
 * Genius 인물 이름 → MusicBrainz 인물 ID.
 * - 후보 이름: 전체, 괄호 앞, 괄호 안("최보라 (Choi Bo Ra)" → 최보라, Choi Bo Ra), 가운데 이니셜 뺀 형태("Ryan S. Jhun" → Ryan Jhun)
 * - MusicBrainz 인물 검색 한 번(후보 이름들을 artist·alias로 OR), score 90 이상이고 type이 Person(또는 미상), 이름·별칭이 후보 이름과 같은 사람
 * - 판단 (judge):
 *   대표 이름(name·sort-name)이 맞으면: 색인(p/)에 작곡·작사·편곡 작품이 있거나 인물 URL 관계에 genius.com 링크
 *   별칭으로만 맞으면 (동명이인 방지): genius.com 링크, 또는 같은 곡의 이미 연결된 Genius 인물(peers)과 색인 작품을 함께함
 * - 근거 있는 후보가 둘 이상이면 연결하지 않는다
 * - 결과는 TwoLevelCache("gl2:")에 저장. 별칭만 맞고 근거가 없던 실패는 peers가 늘면 다시 판단한다
 * - MusicBrainz 오류는 저장하지 않는다 (transientFail로 알 수 있고, 덱이 30초 뒤 1회 다시 시도)
 */
import { TwoLevelCache, type RunOptions } from "./cache";
import { normName, sameName } from "./credits";
import { getIdxPerson } from "./idx";
import { MbError, mbGet } from "./mb/client";
import type { MbArtistLookup, MbArtistSearchResponse } from "./mb/types";

export interface LinkedPerson {
  personId: string;
  name: string;
}

/** 후보 하나의 판단 근거 */
export interface LinkEvidence {
  id: string;
  name: string;
  /** 대표 이름(name·sort-name)이 후보 이름과 같은지 */
  nameMatch: boolean;
  /** 맞은 별칭 (대표 이름이 안 맞을 때) */
  alias?: string;
  /** 색인에 작곡·작사·편곡 작품이 있는지 */
  indexWorks: boolean;
  /** 인물 URL 관계에 genius.com 링크 (확인 안 했으면 undefined) */
  geniusUrl?: boolean;
  /** 같은 곡의 연결된 Genius 인물과 함께한 색인 작품 수 */
  coCredit: number;
  ok: boolean;
}

export interface LinkResult {
  r: LinkedPerson | null;
  /** 판단한 후보들 (보고·디버그용) */
  why: LinkEvidence[];
  /** 별칭만 맞고 근거가 없어 실패: peers가 늘면 다시 판단 */
  aliasPending?: boolean;
  peers?: number;
}

/** 검색에서 인정하는 최소 점수 */
const MIN_SCORE = 90;
/** 검증해 볼 최대 후보 수 (후보마다 MusicBrainz 1회가 더 들 수 있다) */
const MAX_CANDIDATES = 3;

const cache = new TwoLevelCache("gl2:");
/** 화면이 바로 읽는 결과 */
const now = new Map<string, LinkResult>();
const inflight = new Map<string, Promise<LinkedPerson | null>>();
/** 저장하지 않은 일시 실패 (MusicBrainz 503·429) */
const transient = new Set<string>();

/** 후보 이름 (중복 없이) */
export function candidateNames(name: string): string[] {
  const out = [name.trim()];
  const m = name.match(/^(.*?)\s*[(（]\s*([^)）]+?)\s*[)）]\s*$/);
  if (m) out.push(m[1].trim(), m[2].trim());
  // 가운데 이니셜 빼기: "Ryan S. Jhun" → "Ryan Jhun"
  for (const n of [...out]) {
    const w = n.split(/\s+/);
    const kept = w.filter((x, i) => !(i > 0 && i < w.length - 1 && /^\p{L}\.?$/u.test(x)));
    if (kept.length >= 2 && kept.length < w.length) out.push(kept.join(" "));
  }
  const seen = new Set<string>();
  return out.filter((n) => {
    const k = normName(n);
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** 후보를 연결해도 되는지: 대표 이름이 맞으면 색인 작품 또는 genius.com 링크, 별칭만 맞으면 genius.com 링크 또는 공동 크레딧 */
export function judge(e: Pick<LinkEvidence, "nameMatch" | "indexWorks" | "geniusUrl" | "coCredit">): boolean {
  if (e.nameMatch) return e.indexWorks || !!e.geniusUrl;
  return !!e.geniusUrl || e.coCredit > 0;
}

const quote = (s: string) => `"${s.replace(/["\\]/g, "\\$&")}"`;

function read(name: string): LinkResult | undefined {
  const k = normName(name);
  if (now.has(k)) return now.get(k)!;
  const hit = cache.get<LinkResult>(k);
  if (hit) now.set(k, hit);
  return hit ?? undefined;
}

/** 화면에서 바로 읽기 (연결을 시도한 적이 없으면 undefined) */
export function linkedNow(name: string): LinkedPerson | null | undefined {
  return read(name)?.r;
}

/** 판단 근거 (보고·디버그용) */
export function linkWhy(name: string): LinkResult | undefined {
  return read(name);
}

/** 마지막 시도가 MusicBrainz 일시 오류(503·429)로 끝났는지 */
export function transientFail(name: string): boolean {
  return transient.has(normName(name));
}

async function geniusUrlOf(id: string, opts?: RunOptions): Promise<boolean> {
  const a = await mbGet<MbArtistLookup>(`artist/${id}`, { inc: "url-rels" }, opts);
  return (a.relations ?? []).some((r) => r.url?.resource && /(^|\/\/)(www\.)?genius\.com\//i.test(r.url.resource));
}

async function idxWorks(id: string): Promise<Array<[string, string]> | null> {
  try {
    return (await getIdxPerson(id))?.w ?? null;
  } catch {
    return null;
  }
}

/** 같은 곡의 연결된 사람들과 함께한 색인 작품 수 */
async function coCreditCount(works: Array<[string, string]> | null, peers: string[], self: string): Promise<number> {
  if (!works?.length || !peers.length) return 0;
  const mine = new Set(works.map(([w]) => w));
  let n = 0;
  for (const p of peers) {
    if (p === self) continue;
    const pw = await idxWorks(p);
    for (const [w] of pw ?? []) if (mine.has(w)) n++;
  }
  return n;
}

async function link(name: string, peers: string[], opts?: RunOptions): Promise<LinkResult> {
  const names = candidateNames(name);
  if (!names.length) return { r: null, why: [] };
  const query = names.map((n) => `artist:${quote(n)} OR alias:${quote(n)}`).join(" OR ");
  const res = await mbGet<MbArtistSearchResponse>("artist", { query, limit: "10" }, opts);
  const keys = new Set(names.map(normName));
  const same = (o: string) => keys.has(normName(o)) || names.some((n) => sameName(o, n));
  const cands = (res.artists ?? [])
    .filter((a) => a.score >= MIN_SCORE && (!a.type || a.type === "Person"))
    .map((a) => ({
      a,
      nameMatch: [a.name, a["sort-name"]].some((o) => !!o && same(o)),
      alias: (a.aliases ?? []).map((x) => x.name).find((o) => !!o && same(o)),
    }))
    .filter((c) => c.nameMatch || c.alias)
    .slice(0, MAX_CANDIDATES);
  const why: LinkEvidence[] = [];
  for (const { a, nameMatch, alias } of cands) {
    const works = await idxWorks(a.id);
    const indexWorks = !!works?.some(([, code]) => /[CLWA]/.test(code));
    const coCredit = nameMatch ? 0 : await coCreditCount(works, peers, a.id);
    const e: LinkEvidence = { id: a.id, name: a.name, nameMatch, indexWorks, coCredit, ok: false };
    if (!nameMatch) e.alias = alias;
    // genius.com 링크는 다른 근거가 없을 때만 확인 (MusicBrainz 1회)
    if (!judge(e)) e.geniusUrl = await geniusUrlOf(a.id, opts);
    e.ok = judge(e);
    why.push(e);
  }
  const ok = why.filter((e) => e.ok);
  const r = ok.length === 1 ? { personId: ok[0].id, name: ok[0].name } : null;
  const aliasPending = !r && why.some((e) => !e.nameMatch && !e.ok);
  return { r, why, ...(aliasPending ? { aliasPending, peers: peers.length } : {}) };
}

/**
 * 연결 (같은 이름은 한 번만). peers: 같은 곡에서 이미 연결된 사람들의 MusicBrainz ID (별칭만 맞을 때의 공동 크레딧 근거).
 * MusicBrainz 오류는 저장하지 않고 null (다음에 다시 시도)
 */
export function linkGeniusPerson(name: string, opts?: RunOptions & { peers?: string[] }): Promise<LinkedPerson | null> {
  const k = normName(name);
  const peers = opts?.peers ?? [];
  const known = read(name);
  // 별칭만 맞아 근거가 없던 실패는 그때보다 연결된 사람이 늘었으면 다시 판단
  if (known && !(known.aliasPending && peers.length > (known.peers ?? 0))) return Promise.resolve(known.r);
  let p = inflight.get(k);
  if (!p) {
    p = link(name, peers, opts)
      .then((res) => {
        transient.delete(k);
        now.set(k, res);
        cache.set(k, res);
        return res.r;
      })
      .catch((e) => {
        if (e instanceof MbError && (e.status === 503 || e.status === 429)) transient.add(k);
        return null;
      })
      .finally(() => inflight.delete(k));
    inflight.set(k, p);
  }
  return p;
}
