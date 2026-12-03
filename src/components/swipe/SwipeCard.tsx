"use client";
import clsx from "clsx";
import { ExternalLink, Loader2, Pause, Play } from "lucide-react";
import { useEffect, useState } from "react";
import type { AudioFeatures } from "@/lib/audio";
import {
  PERFORMER_ROLE,
  josaIga,
  simLevel,
  spotifyIdOf,
  type CardPerson,
  type DeckCard,
  type SoundMode,
  type Via,
} from "@/lib/deck";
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
  rightLabel,
}: {
  card: DeckCard;
  playing: boolean;
  drag: DragState;
  rightLabel: string;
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
          {intent === "right" ? rightLabel : HINT.left}
        </div>
      )}
    </div>
  );
}

const ROLE_NOUN: Record<string, string> = {
  작곡: "작곡가",
  작사: "작사가",
  "작사·작곡": "작사·작곡가",
  편곡: "편곡가",
  프로듀서: "프로듀서",
};

/**
 * 제목 위 한 줄 이유 문장:
 * - 시작 곡: "시작 곡"
 * - 시작 곡 인물: "{시작 곡}의 작곡가 {이름}이 만든 곡"
 * - 담은 곡 인물: "{담은 곡}에서 만난 {이름}이 만든 곡"
 * - 가수 축: "{담은 곡}에서 만난 {가수}이 부른 다른 곡" 또는 "{시작 곡}의 가수 {가수}이 부른 다른 곡"
 * 사람 이름은 눌러서 집중 가능.
 */
function ReasonLine({
  vias,
  baseTitle,
  contrast,
  focusId,
  onFocus,
}: {
  vias: Via[];
  baseTitle?: string;
  contrast?: boolean;
  focusId: string | null;
  onFocus: (id: string) => void;
}) {
  if (!vias.length) return null;
  // 같은 출처·역할로 묶인 첫 그룹을 대표 이유로 표시 (이름이 여럿이면 · 로 잇는다)
  const first = vias[0];
  const sameGroup = vias.filter(
    (v, idx, arr) =>
      arr.findIndex((x) => x.personId === v.personId) === idx &&
      v.role === first.role &&
      (v.fromTitle ?? "") === (first.fromTitle ?? ""),
  );
  const last = sameGroup[sameGroup.length - 1];
  const isPerformer = first.role === PERFORMER_ROLE;
  const srcTitle = first.fromTitle || baseTitle || "시작 곡";
  const prefix = first.fromTitle
    ? `${first.fromTitle}에서 만난 `
    : isPerformer
      ? `${srcTitle}의 가수 `
      : `${srcTitle}의 ${ROLE_NOUN[first.originRole] ?? first.originRole} `;
  const suffix = isPerformer ? `${josaIga(last.name)} 부른 다른 곡` : `${josaIga(last.name)} 만든 곡`;

  return (
    <p className="mb-1.5 text-[13px] leading-snug text-[#6E6E73]">
      {prefix}
      {sameGroup.map((v, k) => {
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
                "rounded-full font-semibold text-black underline decoration-[#C4C4C8] underline-offset-[3px] hover:decoration-black",
                focused && "bg-black px-1.5 py-0.5 text-white no-underline",
              )}
            >
              {v.name}
            </button>
          </span>
        );
      })}
      {suffix}
      {contrast && <span className="ml-1.5 text-[12px] font-medium text-black">· 다른 분위기</span>}
    </p>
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
  keptLikes = 0,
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
  /** 이미 담은 곡이면 현재 좋아요 수(>=1), 안 담은 곡이면 0 */
  keptLikes?: number;
}) {
  const { drag, handlers } = useSwipe({ onSwipe, onTap });
  void mode;
  const playing = status === "playing";
  const loadingPreview = status === "loading";
  const blocked = status === "blocked";
  const f = card.features;
  const level = !card.isOrigin && base && f ? simLevel(base, f) : null;
  const missingFeatures = !card.isOrigin && (f === null || base === null);
  const [soundHelpOpen, setSoundHelpOpen] = useState(false);
  const noPreview = card.preview === null;
  const clamp = (x: number) => Math.max(0, Math.min(1, x));
  const soundBars =
    !card.isOrigin && base && f
      ? [
          { label: "에너지", baseV: clamp(base.energy), curV: clamp(f.energy) },
          { label: "밝기", baseV: clamp(base.valence), curV: clamp(f.valence) },
          { label: "어쿠스틱", baseV: clamp(base.acousticness), curV: clamp(f.acousticness) },
        ]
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
    const wasOpen = spotifyOpen;
    setSpotifyOpen(true);
    if (spotifyId !== undefined) {
      if (!wasOpen && spotifyId) onOpenWidget?.();
      return;
    }
    setSpotifyLoading(true);
    try {
      const id = await spotifyTrackFor({
        isrc: card.isrc,
        title: card.title,
        artist: card.artist,
        artistAliases: card.artistNames,
      });
      setSpotifyId(id);
      if (id) onOpenWidget?.();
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
  // 이 카드를 데려온 연결 인물 ID (시작 곡 자체는 강조하지 않음)
  const connectedIds = new Set(card.isOrigin ? [] : card.via.map((v) => v.personId));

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
        <Sleeve card={card} playing={playing} drag={drag} rightLabel={keptLikes > 0 ? "더 좋아요" : HINT.right} />
      </div>

      <div className="card-body mx-auto mt-5 w-full max-w-[340px] md:mt-7 md:w-[78%]">
        <div className="mb-1.5 flex flex-wrap items-center gap-2">
          {card.isOrigin ? (
            <p className="text-[12px] font-semibold tracking-[-0.01em] text-[#6E6E73]">시작 곡</p>
          ) : (
            <div className="card-reason-wrap min-w-0 flex-1">
              <ReasonLine
                vias={card.via}
                baseTitle={baseTitle}
                contrast={card.contrast}
                focusId={focusId}
                onFocus={onFocus}
              />
            </div>
          )}
          {keptLikes > 0 && (
            <span className="inline-flex items-center rounded-full border border-black bg-[#FAFAFB] px-2.5 py-0.5 text-[12px] font-semibold text-black tabular-nums">
              담은 곡 · 좋아요 {keptLikes}
            </span>
          )}
        </div>

        <div className="flex items-start gap-3">
          <div className="card-title-wrap min-w-0 flex-1">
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

        <section aria-label="이 곡을 만든 사람" className="mt-4">
          <h3 className="text-[12px] text-[#9A9A9E]">이 곡을 만든 사람</h3>
          <ul className="mt-1.5 flex flex-wrap gap-1.5">
            {merged.mb.map(({ person: p }) => {
              const focused = focusId === p.personId;
              const connected = connectedIds.has(p.personId);
              return (
                <li key={p.personId} className="max-w-full">
                  <button
                    type="button"
                    onClick={() => onDig(p)}
                    aria-pressed={focused}
                    title={focused ? `${p.name} (${p.role}) · 집중 해제` : `${p.name} (${p.role}) · 이 사람으로 파기`}
                    className={clsx(
                      "card-chip-btn inline-flex min-h-[32px] max-w-full items-center gap-1 whitespace-nowrap rounded-full border px-3 text-[13px]",
                      focused
                        ? "border-black bg-black text-white"
                        : connected
                          ? "border-black bg-white font-medium text-black"
                          : "border-[#E5E5E5] text-black hover:border-black",
                    )}
                  >
                    <span className="card-chip-name max-w-[150px] truncate">{p.name}</span>
                    <span className={clsx("shrink-0", focused ? "text-[#D4D4D4]" : "text-[#9A9A9E]")}>{p.role}</span>
                    {connected && (
                      <span
                        className={clsx(
                          "ml-0.5 shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-none",
                          focused ? "bg-white text-black" : "bg-black text-white",
                        )}
                      >
                        연결
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
            {visibleGenius.map((g) => {
              const linked = linkedNow(g.name);
              const on = !!linked && focusId === linked.personId;
              const connected = !!linked && connectedIds.has(linked.personId);
              const roleText = g.roles.join("·");
              return (
                <li key={`g-${g.name}`} className="card-genius-item inline-flex max-w-full items-center gap-0.5">
                  {linked ? (
                    // 연결됨: MusicBrainz 칩과 똑같이 그 사람으로 파기
                    <button
                      type="button"
                      onClick={() => onDig({ personId: linked.personId, name: linked.name, role: geniusRole(g.roles), roles: g.roles })}
                      aria-pressed={on}
                      title={`${g.name} (${roleText}) · Genius 크레딧, MusicBrainz 인물과 연결됨`}
                      className={clsx(
                        "card-chip-btn inline-flex min-h-[32px] max-w-full items-center gap-1 whitespace-nowrap rounded-full border px-3 text-[13px]",
                        on
                          ? "border-black bg-black text-white"
                          : connected
                            ? "border-black bg-white font-medium text-black"
                            : "border-[#B4B4B8] text-black hover:border-black",
                      )}
                    >
                      <span className="card-chip-name max-w-[150px] truncate">{g.name}</span>
                      <span className={clsx("shrink-0", on ? "text-[#D4D4D4]" : "text-[#9A9A9E]")}>{roleText}</span>
                      {connected && (
                        <span
                          className={clsx(
                            "ml-0.5 shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-none",
                            on ? "bg-white text-black" : "bg-black text-white",
                          )}
                        >
                          연결
                        </span>
                      )}
                    </button>
                  ) : (
                    // 아직 연결 전·연결 실패: 누르면 MusicBrainz 인물 찾기 → 찾으면 그 사람으로 파기
                    <button
                      type="button"
                      onClick={() => void pressGenius(g)}
                      aria-busy={linking === g.name}
                      title={`${g.name} (${roleText}, Genius 크레딧) · 누르면 MusicBrainz에서 찾아 파기`}
                      className="card-chip-btn inline-flex min-h-[32px] max-w-full items-center gap-1 whitespace-nowrap rounded-full border border-dashed border-[#C4C4C8] px-3 text-[13px] text-[#6E6E73] hover:border-[#6E6E73]"
                    >
                      <span className="card-chip-name max-w-[140px] truncate">{g.name}</span>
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
              const sid = card.artistIds?.[i] ?? (i === 0 ? card.primaryArtist : undefined);
              const on = !!focusId && focusId === sid;
              const connected = !!sid && connectedIds.has(sid);
              return (
                <li key={`${name}-${i}`} className="max-w-full">
                  <button
                    type="button"
                    onClick={() => onSinger(i, name)}
                    aria-pressed={on}
                    title={`${name} (가수) · 부른 다른 곡 파기`}
                    className={clsx(
                      "card-chip-btn inline-flex min-h-[32px] max-w-full items-center gap-1 whitespace-nowrap rounded-full border px-3 text-[13px]",
                      on
                        ? "border-black bg-black text-white"
                        : connected
                          ? "border-black bg-white font-medium text-black"
                          : "border-[#E5E5E5] text-black hover:border-black",
                    )}
                  >
                    <span className="card-chip-name max-w-[150px] truncate">{name}</span>
                    <span className={clsx("shrink-0", on ? "text-[#D4D4D4]" : "text-[#9A9A9E]")}>가수</span>
                    {connected && (
                      <span
                        className={clsx(
                          "ml-0.5 shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-none",
                          on ? "bg-white text-black" : "bg-black text-white",
                        )}
                      >
                        연결
                      </span>
                    )}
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

        {level && soundBars && base && f && (
          <section aria-label="소리 비교" className="mt-4 border-t border-[#EFEFEF] pt-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <span className="text-[14px] font-bold tracking-[-0.01em] text-black">{level}</span>
                <button
                  type="button"
                  onClick={() => setSoundHelpOpen((v) => !v)}
                  aria-expanded={soundHelpOpen}
                  aria-label="소리 비교 기준 설명"
                  className="inline-flex h-5 w-5 items-center justify-center rounded-full border border-[#D4D4D4] text-[11px] font-semibold leading-none text-[#6E6E73] hover:border-black hover:text-black"
                >
                  ?
                </button>
              </div>
              {base.tempo > 0 && f.tempo > 0 && (
                <span className="text-[12px] text-[#6E6E73] tabular-nums">
                  BPM {Math.round(base.tempo)} → {Math.round(f.tempo)}
                </span>
              )}
            </div>

            {soundHelpOpen && (
              <p className="mt-1.5 rounded-[4px] bg-[#FAFAFB] px-2.5 py-2 text-[12px] leading-relaxed text-[#6E6E73]">
                에너지·밝기·춤·어쿠스틱·빠르기 5가지를 비교해, 실제 곡들끼리 비교했을 때 가까운 쪽 20% 안이면
                &apos;매우 비슷&apos;, 50% 안이면 &apos;비슷&apos;이에요.
              </p>
            )}

            <div className="mt-2.5 space-y-2">
              {soundBars.map((row) => (
                <div key={row.label} className="flex items-center gap-2.5">
                  <span className="w-[52px] shrink-0 text-[12px] text-[#6E6E73]">{row.label}</span>
                  <div className="card-sound-bars-col flex flex-1 flex-col gap-1">
                    <div className="h-[4px] w-full overflow-hidden rounded-full bg-[#F2F2F4]">
                      <div
                        className="h-full rounded-full bg-[#B4B4B8]"
                        style={{ width: `${Math.round(row.baseV * 100)}%` }}
                      />
                    </div>
                    <div className="h-[5px] w-full overflow-hidden rounded-full bg-[#F2F2F4]">
                      <div
                        className="h-full rounded-full bg-black"
                        style={{ width: `${Math.round(row.curV * 100)}%` }}
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <div className="card-sound-legend mt-2 flex items-center gap-3 text-[11px] text-[#9A9A9E]">
              <span className="card-sound-origin inline-flex items-center gap-1">
                <span aria-hidden className="inline-block h-[4px] w-3 shrink-0 rounded-full bg-[#B4B4B8]" />
                <span className="card-sound-origin">{baseTitle ? `시작 곡 (${baseTitle})` : "시작 곡"}</span>
              </span>
              <span className="inline-flex shrink-0 items-center gap-1 text-[#444]">
                <span aria-hidden className="inline-block h-[5px] w-3 rounded-full bg-black" />
                이 곡
              </span>
            </div>
          </section>
        )}

        {missingFeatures && (
          <p className="mt-3 text-[13px] text-[#9A9A9E]">소리 정보가 없어 비교하지 못했어요</p>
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
