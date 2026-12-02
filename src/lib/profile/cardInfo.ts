import { mergeCredits, sameName } from "../credits";
import { PERFORMER_ROLE, type CardPerson, type DeckCard } from "../deck";
import { artistChips } from "../filters";
import { linkedNow } from "../geniusLink";
import { safeDocId } from "./aggregate";
import type { ProfileMaker, ProfileSinger, ProfileSongInput } from "./types";

const normName = (s: string) => s.toLowerCase().normalize("NFKC").replace(/[\s\p{P}\p{S}]+/gu, "");

/** DeckCard에서 프로필 저장용 곡·크레딧·가수 정보를 뽑는다 (Genius ID 보존) */
export function songInputFromCard(card: DeckCard): ProfileSongInput {
  const mbMakers: CardPerson[] =
    card.credits ??
    card.via
      .filter((v) => v.role !== PERFORMER_ROLE)
      .map((v) => ({
        personId: v.personId,
        name: v.name,
        disambiguation: v.disambiguation,
        role: v.role,
        roles: [v.role],
      }));

  const geniusPeople = card.genius && card.genius.found ? card.genius.people : [];
  const merged = mergeCredits(
    mbMakers,
    geniusPeople.map((p) => ({ name: p.name, url: p.url, roles: p.roles })),
  );

  const findGeniusId = (name: string): number | undefined =>
    geniusPeople.find((gp) => sameName(gp.name, name))?.geniusId;

  const makers: ProfileMaker[] = [];
  const makerByNorm = new Map<string, string>();

  for (const { person } of merged.mb) {
    const id = safeDocId(person.personId);
    const geniusId = findGeniusId(person.name);
    makers.push({ id, name: person.name, roles: person.roles, ...(geniusId ? { geniusId } : {}) });
    const nk = normName(person.name);
    if (nk) makerByNorm.set(nk, id);
  }

  const haveIds = new Set(makers.map((m) => m.id));
  for (const g of merged.geniusOnly) {
    const linked = linkedNow(g.name);
    const id = safeDocId(linked ? linked.personId : `gn:${g.name}`);
    if (haveIds.has(id)) continue;
    haveIds.add(id);
    const name = linked ? linked.name : g.name;
    const geniusId = findGeniusId(g.name);
    makers.push({ id, name, roles: g.roles, ...(geniusId ? { geniusId } : {}) });
    const nk = normName(name);
    if (nk && !makerByNorm.has(nk)) makerByNorm.set(nk, id);
  }

  const chipNames = artistChips(card.artist, { credits: card.artistNames, count: card.artistCount });
  const singers: ProfileSinger[] = chipNames.map((name, i) => {
    const nk = normName(name);
    const sameAsMaker = nk ? makerByNorm.get(nk) : undefined;
    if (sameAsMaker) return { id: sameAsMaker, name };
    const fromIds = card.artistIds?.[i];
    if (fromIds) return { id: safeDocId(fromIds), name };
    if (i === 0 && /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(card.primaryArtist)) {
      return { id: safeDocId(card.primaryArtist), name };
    }
    return { id: safeDocId(`sg:${name}`), name };
  });

  return {
    id: safeDocId(card.id),
    title: card.title,
    artist: card.artist,
    cover: card.cover ?? card.preview?.cover ?? null,
    releaseGroupId: card.releaseGroupId ?? null,
    isrc: card.isrc ?? null,
    makers,
    singers,
  };
}
