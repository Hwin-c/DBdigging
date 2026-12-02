"use client";
import clsx from "clsx";
import { ExternalLink, Loader2, Pause, Play } from "lucide-react";
import { useEffect, useState } from "react";
import type { AudioFeatures } from "@/lib/audio";
import {
  PERFORMER_ROLE,
  reasonText,
  simLevel,
  soundDiff,
  spotifyIdOf,
  type CardPerson,
  type DeckCard,
  type SoundMode,
  type Via,
} from "@/lib/deck";
import { similarity } from "@/lib/audio";
import { mergeCredits, roleRank } from "@/lib/credits";
import { linkedNow } from "@/lib/geniusLink";
import { spotifyTrackFor, spotifyTrackUrl } from "@/lib/proxy";
import { artistChips } from "@/lib/filters";
import { player } from "@/lib/preview";
import { Cover } from "./Cover";
import { SWIPE, dragIntent, useSwipe, type DragState, type SwipeDir } from "./useSwipe";

const HINT: Record<SwipeDir, string> = { left: "넘기기", right: "담기" };
/** 연결 안 된 Genius 칩은 이만큼만 보이고 나머지는 "+N명" */
const GENIUS_VISIBLE = 4;

/**
 * LP 한 장: 커버(슬리브) 뒤에 레코드가 숨어 있다가, 재생하면 오른쪽으로 빠져나와 돈다.
 */
function Sleeve({
  card,
  playing,
  drag,
}: {
  card: DeckCard;
  playing: boolean;
  drag: DragState;
}) {
  const intent = dragIntent(drag);
  return (
    <div className="relative mx-auto aspect-square w-[62%] max-w-[340px] md:w-[78%]">
      {/* 레코드 */}
      <div
        aria-hidden
        className={clsx(
          "vinyl absolute inset-[3%] rounded-full motion-safe:transition-transform motion-safe:duration-500 motion-safe:ease-out",
          playing ? "translate-x-[30%]" : "translate-x-[7%]",
        )}
      >
        <div className={clsx("vinyl-spin absolute inset-0 rounded-full", playing && "is-spinning")}>
          <div className="absolute inset-[33%] overflow-hidden rounded-full ring-[3px] ring-black">
            <Cover
              releaseGroupId={card.releaseGroupId}
              isrc={card.isrc}
              fallback={card.cover ?? card.preview?.cover}
              title={card.title}
              artist={card.artist}
              className="h-full w-full"
            />
          </div>
          <div className="absolute left-1/2 top-1/2 h-[3%] w-[3%] -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#F2F2F2]" />
        </div>
      </div>
      {/* 슬리브 */}
      <Cover
        releaseGroupId={card.releaseGroupId}
        isrc={card.isrc}
        fallback={card.cover ?? card.preview?.cover}
        title={card.title}
        artist={card.artist}
        size={500}
        className="sleeve absolute inset-0 rounded-[3px]"
      />
      {intent && (
        <div
          className={clsx(
            "pointer-events-none absolute inset-x-0 top-[38%] mx-auto w-max rounded-full px-4 py-2 text-[15px] font-semibold",
            intent === "right" ? "bg-black text-white" : "bg-white text-black ring-1 ring-black",
          )}
        >
          {HINT[intent]}
        </div>
      )}
    </div>
  );
}

/**
 * 이유 문장 묶기: 같은 역할·같은 출처(시작 곡과 같은 역할, 같은 담은 곡에서 만남)인 이유는 한 줄로.
 * 예: "Kenzie 작곡 · 시작 곡과 같은 작곡" + "JSONG 작곡 · 시작 곡과 같은 작곡" → "Kenzie·JSONG 작곡 · 시작 곡과 같은 작곡"
 */
function groupVias(vias: Via[]): Via[][] {
  const groups = new Map<string, Via[]>();
  const seen = new Set<string>();
  for (const v of vias) {
    if (seen.has(v.personId)) continue; // 같은 사람이 두 번 들어온 경우
    seen.add(v.personId);
    const key = `${v.role}|${v.originRole}|${v.fromTitle ?? ""}`;
    groups.set(key, [...(groups.get(key) ?? []), v]);
  }
  return [...groups.values()];
}

/** 이유 문장 (묶인 사람들). 이름은 눌러서 집중할 수 있는 버튼 */
function Reason({
  vias,
  isOrigin,
  focusId,
  onFocus,
}: {
  vias: Via[];
  isOrigin?: boolean;
  focusId: string | null;
  onFocus: (id: string) => void;
}) {
  // 조사는 마지막 이름에 맞춘다 ("Kenzie·no2zcat이")
  const last = vias[vias.length - 1];
  const text = reasonText(last, isOrigin);
  const prefix = last.fromTitle && !isOrigin ? `${last.fromTitle}에서 만난 ` : "";
  const i = text.indexOf(last.name, prefix.length);
  const names = vias.map((v, k) => {
    const focused = focusId === v.personId;
    return (
      <span key={v.personId}>
        {k > 0 && "·"}
        <button
          type="button"
          onClick={() => onFocus(v.personId)}
          aria-pressed={focused}
          title={focused ? `${v.name} 집중 해제` : `${v.name}에게 집중`}
          className={clsx(
            "rounded-full font-semibold underline decoration-[#C4C4C8] underline-offset-[3px] hover:decoration-black",
            focused && "bg-black px-1.5 text-white no-underline",
          )}
        >
          {v.name}
        </button>
      </span>
    );
  });
  return (
    <span className="inline-block rounded-full border border-[#E5E5E5] px-3 py-1.5 text-[13px] leading-[1.6] text-black">
      {i >= 0 ? (
        <>
          {text.slice(0, i)}
          {names}
          {text.slice(i + last.name.length)}
        </>
      ) : (
        text
      )}
    </span>
  );
}

/** YouTube 공식 임베드 (youtube-nocookie). 누를 때만 불러오고, 열면 미리듣기는 멈춘다 */
function YouTubeEmbed({ id, title, onOpen }: { id: string; title: string; onOpen?: () => void }) {
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [id]);
  if (!open)
    return (
      <button
        type="button"
        onClick={() => {
          player.stop();
          setOpen(true);
          onOpen?.();
        }}
        className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full bg-black px-4 text-[13px] font-semibold text-white"
      >
        <Play className="h-3.5 w-3.5" /> YouTube로 듣기
      </button>
    );
  return (
    <div className="aspect-video w-full overflow-hidden rounded-[3px] bg-black">
      <iframe
        className="h-full w-full"
        src={`https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0`}
        title={`${title} - YouTube`}
        allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
        referrerPolicy="strict-origin-when-cross-origin"
        allowFullScreen
      />
    </div>
  );
}

export function SwipeCard({
  card,
  base,
  baseTitle,
  mode,
  status,
  onSwipe,
  onTap,
  focusId,
  onFocus,
  onDig,
  onSinger,
  onGeniusDig,
  onOpenWidget,
}: {
  card: DeckCard;
  /** 시작 곡 소리 특성 */
  base: AudioFeatures | null | undefined;
  /** 시작 곡 제목 (소리 문장에서 "Flutter보다"처럼 쓴다) */
  baseTitle?: string;
  /** 선택한 소리 방향 */
  mode: SoundMode;
  status: "idle" | "loading" | "playing" | "paused" | "blocked";
  onSwipe: (dir: SwipeDir) => void;
  onTap: () => void;
  focusId: string | null;
  /** 인물 이름을 누르면 그 사람에게 집중 */
  onFocus: (personId: string) => void;
  /** '이 곡을 만든 사람'을 누르면 그 사람으로 파기 */
  onDig: (p: CardPerson) => void;
  /** 가수 칩을 누르면 가수 축(그 가수가 부른 다른 곡). index: artist-credit 순서 */
  onSinger: (index: number, name: string) => void;
  /** Genius 칩: MusicBrainz 인물로 연결해 디깅. 연결 못 하면 false */
  onGeniusDig: (g: { name: string; roles: string[] }) => Promise<boolean>;
  /** Spotify·YouTube 위젯을 열었을 때 (열린 횟수 기록용) */
  onOpenWidget?: () => void;
}) {
  const { drag, handlers } = useSwipe({ onSwipe, onTap });
  const playing = status === "playing";
  const loadingPreview = status === "loading";
  const blocked = status === "blocked";
  const level = !card.isOrigin && base && card.features ? simLevel(base, card.features) : null;
  const diffs = !card.isOrigin && base && card.features ? soundDiff(base, card.features) : [];
  const noPreview = card.preview === null;
  // 선택한 방향과 관련된 값 하나를 시작 곡과 막대로 비교 (숫자는 보이지 않는다)
  const f = card.features;
  const clamp = (x: number) => Math.max(0, Math.min(1, x));
  const bar =
    !card.isOrigin && base && f && (mode === "energetic" || mode === "calm")
      ? {
          label: "에너지",
          rows: [
            { name: baseTitle ?? "시작 곡", v: clamp(base.energy), strong: false },
            { name: "이 곡", v: clamp(f.energy), strong: true },
          ],
        }
      : !card.isOrigin && base && f && mode === "new"
        ? { label: "분위기 차이", rows: [{ name: "이 곡", v: clamp((1 - similarity(base, f)) / 0.5), strong: true }] }
        : null;
  // 이 곡을 만든 사람: 색인 카드는 작품 조각의 크레딧(이름을 받는 동안은 데려온 사람), API 카드는 지금 가진 정보
  const makers: CardPerson[] =
    card.credits ??
    card.via
      .filter((v) => v.role !== PERFORMER_ROLE)
      .map((v) => ({ personId: v.personId, name: v.name, disambiguation: v.disambiguation, role: v.role, roles: [v.role] }));
  // Genius 크레딧 합치기: 같은 사람·같은 역할이면 MusicBrainz 칩에 합치고, Genius에만 있는 사람은 따로 (디깅 없이 Genius 링크)
  const genius = card.genius && card.genius.found ? card.genius : null;
  const merged = mergeCredits(
    makers,
    (genius?.people ?? []).map((p) => ({ name: p.name, url: p.url, roles: p.roles })),
  );
  // Genius에만 있는 사람: 연결된 사람이 이미 MusicBrainz 칩이면 빼고, 역할 순서(작곡·작사·편곡·프로듀서)로
  const makerIds = new Set(makers.map((m) => m.personId));
  const geniusOnly = merged.geniusOnly
    .filter((g) => {
      const l = linkedNow(g.name);
      return !(l && makerIds.has(l.personId));
    })
    .sort((a, b) => roleRank(a.roles) - roleRank(b.roles));
  const [showAllGenius, setShowAllGenius] = useState(false);
  const [linking, setLinking] = useState<string | null>(null);
  const [linkFail, setLinkFail] = useState<{ name: string; url: string | null } | null>(null);
  const visibleGenius = showAllGenius ? geniusOnly : geniusOnly.slice(0, GENIUS_VISIBLE);
  const geniusRole = (roles: string[]) => [...roles].sort((a, b) => roleRank([a]) - roleRank([b]))[0] ?? "작곡";
  const pressGenius = async (g: { name: string; url: string | null; roles: string[] }) => {
    if (linking) return;
    setLinkFail(null);
    setLinking(g.name);
    const ok = await onGeniusDig(g);
    setLinking(null);
    if (!ok) setLinkFail({ name: g.name, url: g.url });
  };
  // Spotify 위젯: 누를 때만 곡 ID를 받는다 (Spotify 카드는 이미 곡 ID를 알고 있다)
  const spCardId = spotifyIdOf(card.id);
  const [spotifyId, setSpotifyId] = useState<string | null | undefined>(spCardId);
  const [spotifyOpen, setSpotifyOpen] = useState(false);
  const [spotifyLoading, setSpotifyLoading] = useState(false);
  const openSpotify = async () => {
    player.stop(); // 기존 미리듣기는 멈춘다
    if (!spotifyOpen) onOpenWidget?.();
    setSpotifyOpen(true);
    if (spotifyId !== undefined) return;
    setSpotifyLoading(true);
    try {
      setSpotifyId(await spotifyTrackFor({ isrc: card.isrc, title: card.title, artist: card.artist }));
    } catch {
      setSpotifyId(null);
    } finally {
      setSpotifyLoading(false);
    }
  };
  const q = encodeURIComponent(`${card.title} ${card.artist}`);
  const ytSearch = `https://www.youtube.com/results?search_query=${q}`;
  // Spotify는 API 없이 검색 주소만 연다 (개발 모드 제한, 키를 브라우저에 둘 수 없음)
  const spotify = spotifyId ? spotifyTrackUrl(spotifyId) : `https://open.spotify.com/search/${q}`;
  // Apple Music: iTunes 미리듣기면 그 곡 페이지, 아니면 검색
  const apple =
    card.preview?.source === "itunes" && card.preview.link ? card.preview.link : `https://music.apple.com/search?term=${q}`;
  // 가수 칩: "IU feat. DEAN" → IU, DEAN (artist-credit 기준, 그룹명 안의 &는 나누지 않음)
  const singers = artistChips(card.artist, { credits: card.artistNames, count: card.artistCount });
  const reasonGroups = groupVias(card.via);

  return (
    <article
      aria-label={`${card.title}, ${card.artist}`}
      className="relative"
      style={{
        transform: `translate3d(${drag.x}px, ${Math.min(drag.y, 40)}px, 0) rotate(${drag.x * SWIPE.ROTATE}deg)`,
        transition: drag.active ? "none" : "transform 220ms cubic-bezier(.2,.8,.2,1)",
      }}
    >
      {/* 스와이프는 커버 영역에서 좌우만: pan-y로 세로 스크롤은 브라우저가 처리 */}
      <div {...handlers} className="cursor-grab touch-pan-y select-none active:cursor-grabbing">
        <Sleeve card={card} playing={playing} drag={drag} />
      </div>

      <div className="mx-auto mt-5 w-full max-w-[340px] md:mt-7 md:w-[78%]">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="break-words text-[26px] font-bold leading-[1.15] tracking-[-0.03em] text-black">
              {card.title}
            </h2>
            <p className="mt-1 truncate text-[15px] text-[#6E6E73]">{card.artist}</p>
          </div>
          <button
            type="button"
            onClick={onTap}
            aria-label={playing ? "정지" : loadingPreview ? "불러오는 중" : blocked ? "탭해서 재생" : "30초 미리듣기"}
            aria-busy={loadingPreview}
            className="mt-0.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-black text-white disabled:bg-[#D4D4D4]"
            disabled={noPreview}
          >
            {playing ? (
              <Pause className="h-[18px] w-[18px]" />
            ) : loadingPreview ? (
              <Loader2 className="h-[18px] w-[18px] animate-spin motion-reduce:animate-none" />
            ) : (
              <Play className="ml-0.5 h-[18px] w-[18px]" />
            )}
          </button>
        </div>

        <ul className="mt-4 flex flex-wrap gap-1.5">
          {card.isOrigin && (
            <li className="rounded-full bg-black px-3 py-1.5 text-[13px] text-white">시작 곡</li>
          )}
          {card.contrast && (
            <li className="rounded-full bg-black px-3 py-1.5 text-[13px] text-white">같은 사람, 다른 분위기</li>
          )}
          {reasonGroups.map((g) => (
            <li key={g.map((v) => v.personId).join("|")}>
              <Reason vias={g} isOrigin={card.isOrigin} focusId={focusId} onFocus={onFocus} />
            </li>
          ))}
        </ul>

        <section aria-label="이 곡을 만든 사람" className="mt-4">
          <h3 className="text-[12px] text-[#9A9A9E]">이 곡을 만든 사람</h3>
          <ul className="mt-1.5 flex flex-wrap gap-1.5">
            {merged.mb.map(({ person: p }) => (
              <li key={p.personId} className="max-w-full">
                <button
                  type="button"
                  onClick={() => onDig(p)}
                  aria-pressed={focusId === p.personId}
                  title={focusId === p.personId ? `${p.name} (${p.role}) · 집중 해제` : `${p.name} (${p.role}) · 이 사람으로 파기`}
                  className={clsx(
                    "inline-flex min-h-[32px] max-w-full items-center gap-1 whitespace-nowrap rounded-full border px-3 text-[13px]",
                    focusId === p.personId ? "border-black bg-black text-white" : "border-[#E5E5E5] text-black hover:border-black",
                  )}
                >
                  <span className="max-w-[150px] truncate">{p.name}</span>
                  <span className={clsx("shrink-0", focusId === p.personId ? "text-[#D4D4D4]" : "text-[#9A9A9E]")}>{p.role}</span>
                </button>
              </li>
            ))}
            {visibleGenius.map((g) => {
              const linked = linkedNow(g.name);
              const on = !!linked && focusId === linked.personId;
              const roleText = g.roles.join("·");
              return (
                <li key={`g-${g.name}`} className="inline-flex max-w-full items-center gap-0.5">
                  {linked ? (
                    // 연결됨: MusicBrainz 칩과 똑같이 그 사람으로 파기
                    <button
                      type="button"
                      onClick={() => onDig({ personId: linked.personId, name: linked.name, role: geniusRole(g.roles), roles: g.roles })}
                      aria-pressed={on}
                      title={`${g.name} (${roleText}) · Genius 크레딧, MusicBrainz 인물과 연결됨`}
                      className={clsx(
                        "inline-flex min-h-[32px] max-w-full items-center gap-1 whitespace-nowrap rounded-full border px-3 text-[13px]",
                        on ? "border-black bg-black text-white" : "border-[#B4B4B8] text-black hover:border-black",
                      )}
                    >
                      <span className="max-w-[150px] truncate">{g.name}</span>
                      <span className={clsx("shrink-0", on ? "text-[#D4D4D4]" : "text-[#9A9A9E]")}>{roleText}</span>
                    </button>
                  ) : (
                    // 아직 연결 전·연결 실패: 누르면 MusicBrainz 인물 찾기 → 찾으면 그 사람으로 파기
                    <button
                      type="button"
                      onClick={() => void pressGenius(g)}
                      aria-busy={linking === g.name}
                      title={`${g.name} (${roleText}, Genius 크레딧) · 누르면 MusicBrainz에서 찾아 파기`}
                      className="inline-flex min-h-[32px] max-w-full items-center gap-1 whitespace-nowrap rounded-full border border-dashed border-[#C4C4C8] px-3 text-[13px] text-[#6E6E73] hover:border-[#6E6E73]"
                    >
                      <span className="max-w-[140px] truncate">{g.name}</span>
                      <span className="shrink-0 text-[#9A9A9E]">{roleText}</span>
                      {linking === g.name ? (
                        <Loader2 className="ml-0.5 h-3 w-3 shrink-0 animate-spin motion-reduce:animate-none" aria-label="연결 중" />
                      ) : (
                        <span className="ml-0.5 shrink-0 text-[10px] font-semibold uppercase tracking-[0.02em] text-[#B4B4B8]">Genius</span>
                      )}
                    </button>
                  )}
                  <a
                    href={g.url ?? genius?.genius.url ?? "https://genius.com"}
                    target="_blank"
                    rel="noreferrer"
                    aria-label={`${g.name} Genius에서 보기`}
                    className="flex h-8 w-6 shrink-0 items-center justify-center text-[#B4B4B8] hover:text-black"
                  >
                    <ExternalLink className="h-3 w-3" />
                  </a>
                </li>
              );
            })}
            {!showAllGenius && geniusOnly.length > GENIUS_VISIBLE && (
              <li>
                <button
                  type="button"
                  onClick={() => setShowAllGenius(true)}
                  className="min-h-[32px] whitespace-nowrap rounded-full border border-dashed border-[#C4C4C8] px-3 text-[13px] text-[#6E6E73] hover:border-[#6E6E73]"
                >
                  +{geniusOnly.length - GENIUS_VISIBLE}명
                </button>
              </li>
            )}
            {singers.map((name, i) => {
              const on = !!focusId && focusId === (card.artistIds?.[i] ?? (i === 0 ? card.primaryArtist : undefined));
              return (
                <li key={`${name}-${i}`} className="max-w-full">
                  <button
                    type="button"
                    onClick={() => onSinger(i, name)}
                    aria-pressed={on}
                    title={`${name} (가수) · 부른 다른 곡 파기`}
                    className={clsx(
                      "inline-flex min-h-[32px] max-w-full items-center gap-1 whitespace-nowrap rounded-full border px-3 text-[13px]",
                      on ? "border-black bg-black text-white" : "border-[#E5E5E5] text-black hover:border-black",
                    )}
                  >
                    <span className="max-w-[150px] truncate">{name}</span>
                    <span className={clsx("shrink-0", on ? "text-[#D4D4D4]" : "text-[#9A9A9E]")}>가수</span>
                  </button>
                </li>
              );
            })}
          </ul>
          {linkFail && (
            <p role="status" className="mt-2 text-[12px] text-black">
              MusicBrainz에서 이 사람을 찾지 못했어요{" "}
              <a
                href={linkFail.url ?? genius?.genius.url ?? "https://genius.com"}
                target="_blank"
                rel="noreferrer"
                className="underline underline-offset-2"
              >
                Genius에서 보기
              </a>
            </p>
          )}
          <p className="mt-2 text-[11px] text-[#9A9A9E]">
            {spCardId ? (
              <>
                크레딧 출처:{" "}
                <a href={spotifyTrackUrl(spCardId)} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-black">
                  Spotify
                </a>
                {" · "}
                {genius?.genius.url ? (
                  <a href={genius.genius.url} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-black">
                    Genius
                  </a>
                ) : (
                  "Genius"
                )}
              </>
            ) : (
              <>
                크레딧 출처: MusicBrainz
                {genius && (
                  <>
                    {" · "}
                    <a href={genius.genius.url ?? "https://genius.com"} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-black">
                      Genius
                    </a>
                  </>
                )}
              </>
            )}
          </p>
          {!spCardId && (
            <a
              href={`https://musicbrainz.org/recording/${card.id}`}
              target="_blank"
              rel="noreferrer"
              className="mt-1 inline-block text-[11px] text-[#9A9A9E] underline underline-offset-2 hover:text-black"
            >
              크레딧이 틀렸나요? MusicBrainz에서 고치기
            </a>
          )}
        </section>

        {level && (
          <p className="mt-3 text-[14px] leading-relaxed text-[#6E6E73]">
            {!card.contrast && <span className="font-semibold text-black">{level}</span>}
            {!card.contrast && diffs.length > 0 && <span>, </span>}
            {diffs.length > 0 ? `${baseTitle ?? "시작 곡"}보다 ${diffs.join(", ")} 곡` : card.contrast ? "" : " 분위기"}
          </p>
        )}

        {bar && (
          <div className="mt-3" aria-label={`${bar.label}: 시작 곡과 비교`}>
            <p className="text-[12px] text-[#9A9A9E]">{bar.label}</p>
            <div className="mt-1 space-y-1">
              {bar.rows.map((r) => (
                <div key={r.name} className="flex items-center gap-2">
                  <span className="w-[56px] shrink-0 truncate text-[11px] text-[#6E6E73]">{r.name}</span>
                  <div className="h-1 flex-1 rounded-full bg-[#EFEFEF]">
                    <div className={clsx("h-1 rounded-full", r.strong ? "bg-black" : "bg-[#B4B4B8]")} style={{ width: `${Math.round(r.v * 100)}%` }} />
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {(loadingPreview || blocked) && (
          <p role="status" className={blocked ? "mt-3 text-[13px] font-semibold text-black" : "mt-3 text-[13px] text-[#6E6E73]"}>
            {blocked ? "탭해서 재생" : "미리듣기 불러오는 중"}
          </p>
        )}

        {/* 재생 순서: Deezer → iTunes (미리듣기 버튼) → Spotify 위젯 → YouTube 임베드 → 아래 검색 링크 */}
        {noPreview && (
          <div className="mt-3">
            <p className="text-[13px] text-[#6E6E73]">미리듣기 없음</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {!spotifyOpen && (
                <button
                  type="button"
                  onClick={() => void openSpotify()}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full bg-black px-4 text-[13px] font-semibold text-white"
                >
                  <Play className="h-3.5 w-3.5" /> Spotify로 듣기
                </button>
              )}
              {card.yt && <YouTubeEmbed id={card.yt} title={card.title} onOpen={onOpenWidget} />}
            </div>
            {spotifyOpen && (
              <div className="mt-2">
                {spotifyLoading ? (
                  <p className="text-[13px] text-[#6E6E73]">Spotify에서 찾는 중</p>
                ) : spotifyId ? (
                  <iframe
                    src={`https://open.spotify.com/embed/track/${spotifyId}`}
                    title={`${card.title} - Spotify`}
                    width="100%"
                    height={152}
                    loading="lazy"
                    allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"
                    className="rounded-[12px] border-0"
                  />
                ) : (
                  <p className="text-[13px] text-[#6E6E73]">Spotify에서 이 곡을 찾지 못했어요. 아래에서 찾아 들어 보세요</p>
                )}
              </div>
            )}
          </div>
        )}

        {/* 듣기 링크만: Spotify · Apple Music · YouTube 검색 */}
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-[#6E6E73]">
          {[
            { href: spotify, label: "Spotify" },
            { href: apple, label: "Apple Music" },
            { href: ytSearch, label: "YouTube" },
          ].map((l) => (
            <a
              key={l.label}
              href={l.href}
              target="_blank"
              rel="noreferrer"
              className="inline-flex min-h-[32px] items-center gap-1 hover:text-black"
            >
              {l.label} <ExternalLink className="h-3 w-3" />
            </a>
          ))}
        </div>
      </div>
    </article>
  );
}
