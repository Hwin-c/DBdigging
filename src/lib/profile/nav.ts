import { getIdxPerson, getIdxWork } from "../idx";

/** 인물 노드·항목을 눌렀을 때 그 사람으로 디깅을 시작할 주소 생성 */
export async function buildPersonDigHref(person: {
  id: string;
  name: string;
  roles: string[];
  sampleSongId?: string;
}): Promise<string | null> {
  let songId = person.sampleSongId;
  const rawId = person.id.startsWith("p:") ? person.id.slice(2) : person.id;

  if (!songId && /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(rawId)) {
    const ip = await getIdxPerson(rawId);
    for (const [wid] of (ip?.w ?? []).slice(0, 6)) {
      const w = await getIdxWork(wid);
      if (w?.r?.id) {
        songId = w.r.id;
        break;
      }
    }
  }

  if (!songId) return null;
  const sp = new URLSearchParams({
    dig: songId,
    pId: rawId,
    pName: person.name,
    pRole: person.roles[0] ?? "작곡",
  });
  return `/?${sp.toString()}`;
}
