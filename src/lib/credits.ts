/**
 * MusicBrainz 크레딧과 Genius 크레딧 합치기.
 * 같은 사람 판단은 scripts/genius_probe.mjs의 sameName 규칙과 같다:
 * "최보라 (Choi Bo Ra)"처럼 한글 (로마자) 표기는 양쪽 다 비교, "Ryan S. Jhun"과 "RYAN JHUN"은 단어 포함으로 같게 본다.
 */

export const normName = (s: string | null | undefined) =>
  (s ?? "").toLowerCase().normalize("NFKC").replace(/[\s\p{P}\p{S}]+/gu, "");

/** 이름 비교 후보: 전체, 괄호 앞, 괄호 안 */
function nameKeys(n: string): Set<string> {
  const out = new Set([normName(n)]);
  const m = n.match(/^(.*?)\s*[([（]\s*([^)\]）]+?)\s*[)\]）]\s*$/);
  if (m) {
    out.add(normName(m[1]));
    out.add(normName(m[2]));
  }
  out.delete("");
  return out;
}

const words = (n: string) =>
  n
    .toLowerCase()
    .normalize("NFKC")
    .split(/[\s\p{P}\p{S}]+/u)
    .filter(Boolean);

/** 괄호 앞·안 표기를 따로 (괄호가 없으면 그대로) */
function nameParts(n: string): string[] {
  const m = n.match(/^(.*?)\s*[(（]\s*([^)）]+?)\s*[)）]\s*$/);
  return m ? [m[1], m[2]] : [n];
}

export function sameName(a: string, b: string): boolean {
  const kb = nameKeys(b);
  if ([...nameKeys(a)].some((k) => kb.has(k))) return true;
  for (const x of nameParts(a))
    for (const y of nameParts(b)) {
      const wx = words(x);
      const wy = words(y);
      if (wx.length < 2 || wy.length < 2) continue;
      const sx = new Set(wx);
      const sy = new Set(wy);
      if (wx.every((w) => sy.has(w)) || wy.every((w) => sx.has(w))) return true;
    }
  return false;
}

/** 역할이 겹치는지 ("작사·작곡"은 작곡·작사 어느 쪽과도 겹친다) */
function expand(role: string): string[] {
  return role === "작사·작곡" ? ["작곡", "작사", "작사·작곡"] : [role];
}
export function rolesOverlap(a: string[], b: string[]): boolean {
  const sa = new Set(a.flatMap(expand));
  return b.flatMap(expand).some((r) => sa.has(r));
}

export interface MbMaker {
  personId: string;
  name: string;
  role: string;
  roles: string[];
}

export interface GeniusMaker {
  name: string;
  url: string | null;
  roles: string[];
}

/** 합친 결과: MusicBrainz 인물(디깅 가능, Genius에도 있으면 genius 표시)과 Genius에만 있는 인물 */
export interface MergedCredits<M extends MbMaker> {
  mb: Array<{ person: M; alsoGenius: boolean }>;
  geniusOnly: GeniusMaker[];
}

/**
 * 같은 이름이고 역할이 겹치는 Genius 인물은 MusicBrainz 인물에 합친다 (칩은 MusicBrainz 그대로).
 * 나머지 Genius 인물은 따로 (같은 이름인데 역할이 다르면 다른 역할로 참여한 것이므로 따로 보여 준다).
 */
export function mergeCredits<M extends MbMaker>(mb: M[], genius: GeniusMaker[]): MergedCredits<M> {
  const used = new Set<number>();
  const mbOut = mb.map((person) => {
    const i = genius.findIndex(
      (g, k) => !used.has(k) && sameName(person.name, g.name) && rolesOverlap(person.roles.length ? person.roles : [person.role], g.roles),
    );
    if (i >= 0) used.add(i);
    return { person, alsoGenius: i >= 0 };
  });
  return { mb: mbOut, geniusOnly: genius.filter((_, k) => !used.has(k)) };
}

/** 합친 뒤 서로 다른 사람 수 (측정용) */
export function mergedCount(mb: MbMaker[], genius: GeniusMaker[]): number {
  const m = mergeCredits(mb, genius);
  return m.mb.length + m.geniusOnly.length;
}
