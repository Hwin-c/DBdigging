/**
 * Genius 인물 이름 → MusicBrainz 인물 ID.
 * - 후보 이름: 전체, 괄호 앞, 괄호 안("최보라 (Choi Bo Ra)" → 최보라, Choi Bo Ra), 가운데 이니셜 뺀 형태("Ryan S. Jhun" → Ryan Jhun)
 * - MusicBrainz 인물 검색 한 번(후보 이름들을 artist·alias로 OR), score 90 이상이고 type이 Person(또는 미상), 이름·별칭이 후보 이름과 같은 사람
 * - 검증: 색인(p/)에 작곡·작사·편곡 작품이 있거나, MusicBrainz 인물 URL 관계에 genius.com 링크가 있어야 인정
 * - 검증된 후보가 둘 이상이면 연결하지 않는다 (동명이인 방지)
 * - 결과(실패 포함)는 TwoLevelCache에 저장. linkedNow로 화면이 동기적으로 읽는다
 */
import { TwoLevelCache, type RunOptions } from "./cache";
import { normName, sameName } from "./credits";
import { getIdxPerson } from "./idx";
import { mbGet } from "./mb/client";
import type { MbArtistLookup, MbArtistSearchResponse } from "./mb/types";

export interface LinkedPerson {
  personId: string;
  name: string;
}

/** 검색에서 인정하는 최소 점수 */
const MIN_SCORE = 90;
/** 검증해 볼 최대 후보 수 (후보마다 MusicBrainz 1회가 더 들 수 있다) */
const MAX_CANDIDATES = 3;

const cache = new TwoLevelCache("gl:");
/** 화면이 바로 읽는 결과: undefined 아직 안 해 봄, null 실패, 값 연결됨 */
const now = new Map<string, LinkedPerson | null>();
const inflight = new Map<string, Promise<LinkedPerson | null>>();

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

const quote = (s: string) => `"${s.replace(/["\\]/g, "\\$&")}"`;

/** 화면에서 바로 읽기 (연결을 시도한 적이 없으면 undefined) */
export function linkedNow(name: string): LinkedPerson | null | undefined {
  const k = normName(name);
  if (now.has(k)) return now.get(k)!;
  const hit = cache.get<{ r: LinkedPerson | null }>(k);
  if (hit) {
    now.set(k, hit.r);
    return hit.r;
  }
  return undefined;
}

async function verified(id: string, opts?: RunOptions): Promise<boolean> {
  try {
    const p = await getIdxPerson(id);
    if (p?.w.some(([, code]) => /[CLWA]/.test(code))) return true;
  } catch {
    /* 색인 없음: MusicBrainz로 */
  }
  const a = await mbGet<MbArtistLookup>(`artist/${id}`, { inc: "url-rels" }, opts);
  return (a.relations ?? []).some((r) => r.url?.resource && /(^|\/\/)(www\.)?genius\.com\//i.test(r.url.resource));
}

async function link(name: string, opts?: RunOptions): Promise<LinkedPerson | null> {
  const names = candidateNames(name);
  if (!names.length) return null;
  const query = names.map((n) => `artist:${quote(n)} OR alias:${quote(n)}`).join(" OR ");
  const res = await mbGet<MbArtistSearchResponse>("artist", { query, limit: "10" }, opts);
  const keys = new Set(names.map(normName));
  const cands = (res.artists ?? [])
    .filter((a) => a.score >= MIN_SCORE && (!a.type || a.type === "Person"))
    .filter((a) => {
      const own = [a.name, a["sort-name"], ...(a.aliases ?? []).map((x) => x.name)];
      return own.some((o) => keys.has(normName(o)) || names.some((n) => sameName(o, n)));
    })
    .slice(0, MAX_CANDIDATES);
  const ok: LinkedPerson[] = [];
  for (const c of cands) {
    if (await verified(c.id, opts)) ok.push({ personId: c.id, name: c.name });
  }
  return ok.length === 1 ? ok[0] : null;
}

/** 연결 (같은 이름은 한 번만). MusicBrainz 오류는 저장하지 않고 null (다음에 다시 시도) */
export function linkGeniusPerson(name: string, opts?: RunOptions): Promise<LinkedPerson | null> {
  const k = normName(name);
  const known = linkedNow(name);
  if (known !== undefined) return Promise.resolve(known);
  let p = inflight.get(k);
  if (!p) {
    p = link(name, opts)
      .then((r) => {
        now.set(k, r);
        cache.set(k, { r });
        return r;
      })
      .catch(() => null)
      .finally(() => inflight.delete(k));
    inflight.set(k, p);
  }
  return p;
}
