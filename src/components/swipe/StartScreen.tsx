"use client";
import clsx from "clsx";
import { Loader2, Search } from "lucide-react";
import { Fragment, useEffect, useState } from "react";
import { useAsync } from "@/hooks/useAsync";
import { spotifySearch, spotifyTrackUrl, type SpotifyTrack } from "@/lib/proxy";
import { rememberSpotifyTrack } from "@/lib/deck";
import { artistMatches } from "@/lib/filters";
import { resolveWithRetry, startSearch } from "@/lib/startSearch";
import { MbError } from "@/lib/mb/client";
import { Cover } from "./Cover";
import type { ExampleSong } from "./examples";
import { MyFrequentSection } from "../profile/MyFrequentSection";

/**
 * 흩어져 떠 있는 커버 자리 (화면 비율 %). 가운데 제목·검색 영역은 비워 둔다.
 * size: 커버 한 변(px), rot: 기울기(deg)
 */
const SPOTS = [
  { left: 9, top: 13, size: 92, rot: -6 },
  { left: 46, top: 7, size: 74, rot: 4 },
  { left: 82, top: 12, size: 104, rot: 7 },
  { left: 22, top: 30, size: 66, rot: 5 },
  { left: 72, top: 30, size: 58, rot: -4 },
  { left: 13, top: 58, size: 80, rot: 3 },
  { left: 85, top: 52, size: 70, rot: -7 },
  { left: 30, top: 74, size: 62, rot: -3 },
  { left: 62, top: 76, size: 88, rot: 5 },
];

/** 모바일: 위·아래 띠에만 */
const SPOTS_MOBILE = [
  { left: 8, top: 5, size: 64, rot: -6 },
  { left: 40, top: 2, size: 52, rot: 4 },
  { left: 74, top: 6, size: 70, rot: 6 },
  { left: 14, top: 84, size: 56, rot: 5 },
  { left: 50, top: 87, size: 66, rot: -5 },
  { left: 80, top: 82, size: 50, rot: -3 },
];

export interface FloatingSong {
  id: string;
  title: string;
  artist: string;
  isrc?: string;
  releaseGroupId?: string;
  /** 알고 있는 커버 주소 (담은 곡·인기곡) */
  cover?: string;
  /** Apple Music 인기곡처럼 아직 MBID가 없어 Spotify 검색 → ISRC로 시작할 곡 */
  resolveViaSpotify?: boolean;
}

function FloatingCovers({
  songs,
  spots,
  className,
  onPick,
}: {
  songs: FloatingSong[];
  spots: typeof SPOTS;
  className: string;
  onPick: (s: FloatingSong) => void;
}) {
  return (
    <div className={clsx("pointer-events-none absolute inset-0", className)}>
      {spots.map((spot, i) => {
        const s = songs[i % songs.length];
        if (!s) return null;
        return (
          <button
            key={`${s.id}-${i}`}
            type="button"
            onClick={() => onPick(s)}
            aria-label={`${s.title} ${s.artist}로 시작`}
            title={`${s.title} · ${s.artist}`}
            className="float-cover pointer-events-auto absolute -translate-x-1/2 rounded-[3px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-black"
            style={
              {
                left: `${spot.left}%`,
                top: `${spot.top}%`,
                width: spot.size,
                height: spot.size,
                "--float-rot": `${spot.rot}deg`,
                "--float-dur": `${7 + (i % 4) * 1.3}s`,
                "--float-delay": `${-i * 1.1}s`,
              } as React.CSSProperties
            }
          >
            <Cover
              // 시작 화면은 빠른 Deezer 커버(ISRC)를 먼저, 없으면 Cover Art Archive
              releaseGroupId={s.releaseGroupId}
              fallback={s.cover}
              preferDeezer
              isrc={s.isrc}
              title={s.title}
              artist={s.artist}
              quiet
              className="sleeve h-full w-full rounded-[3px]"
            />
          </button>
        );
      })}
    </div>
  );
}

export interface StartExampleSong extends ExampleSong {
  cover?: string;
  appleUrl?: string;
  /** /api/popular에서 온 곡: 누르면 Spotify 검색 → ISRC 경로로 시작 */
  resolveViaSpotify?: boolean;
}

export function StartScreen({
  floating,
  examples,
  examplesLabel,
  onStart,
}: {
  /** 떠 있는 커버: 디깅 노트에 담은 곡 먼저, 모자라면 예시 곡 */
  floating: FloatingSong[];
  /** 시작 화면 예시·인기 곡 */
  examples: StartExampleSong[];
  /** 예시 곡 머리글 ("요즘 많이 듣는 곡 · 기준 2026-12-02"). 기본 예시 곡이면 없음 */
  examplesLabel?: string;
  onStart: (song: { id: string; title: string; artist: string }) => void;
}) {
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  const [mobilePlaceholder, setMobilePlaceholder] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 640px)");
    const sync = () => setMobilePlaceholder(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);
  const search = useAsync(query ? () => startSearch(query) : null, [query]);
  const showing = !!query;
  // Spotify 곡을 고르면 MusicBrainz 녹음을 찾는 동안 그 줄에 표시
  const [resolving, setResolving] = useState<string | null>(null);
  const [resolveError, setResolveError] = useState<{ id: string; text: string; busy?: boolean } | null>(null);

  const pickSpotify = async (t: SpotifyTrack) => {
    if (resolving) return;
    rememberSpotifyTrack(t);
    setResolving(t.id);
    setResolveError(null);
    const artist = t.artists.map((a) => a.name).join(", ");
    try {
      const r = await resolveWithRetry(t);
      if (r) onStart({ id: r.id, title: t.name, artist });
      else onStart({ id: `sp:${t.id}`, title: t.name, artist });
    } catch (e) {
      if (e instanceof MbError && e.status === 503) {
        onStart({ id: `sp:${t.id}`, title: t.name, artist });
      } else {
        setResolveError({
          id: t.id,
          text: e instanceof Error ? e.message : "MusicBrainz에서 찾지 못했어요",
        });
      }
    } finally {
      setResolving(null);
    }
  };

  /** /api/popular 곡 클릭: 기존 Spotify 검색 → ISRC → MusicBrainz 경로로 시작 */
  const pickPopularOrExample = async (s: { id: string; title: string; artist: string; resolveViaSpotify?: boolean }) => {
    if (!s.resolveViaSpotify) {
      onStart(s);
      return;
    }
    if (resolving) return;
    setResolving(s.id);
    setResolveError(null);
    try {
      const items = await spotifySearch(`${s.title} ${s.artist}`, 5);
      const best =
        items.find((t) =>
          t.artists.some((a) => artistMatches(a.name, s.artist) || (!!a.nameEn && artistMatches(a.nameEn, s.artist))),
        ) ?? items[0];
      if (best) {
        rememberSpotifyTrack(best);
        const artist = best.artists.map((a) => a.name).join(", ");
        try {
          const r = await resolveWithRetry(best);
          onStart({ id: r ? r.id : `sp:${best.id}`, title: best.name, artist });
        } catch (e) {
          if (e instanceof MbError && e.status === 503) {
            onStart({ id: `sp:${best.id}`, title: best.name, artist });
          } else {
            onStart({ id: `sp:${best.id}`, title: best.name, artist });
          }
        }
        return;
      }
      // Spotify 검색 결과가 없으면 검색 화면으로 넘겨 수동 선택
      setText(`${s.title} ${s.artist}`);
      setQuery(`${s.title} ${s.artist}`);
    } catch {
      setText(`${s.title} ${s.artist}`);
      setQuery(`${s.title} ${s.artist}`);
    } finally {
      setResolving(null);
    }
  };

  const trackRow = (t: SpotifyTrack) => (
    <li key={t.id} className="py-2.5">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => void pickSpotify(t)}
          disabled={!!resolving}
          className="flex min-h-[56px] min-w-0 flex-1 items-center gap-3 text-left hover:bg-[#FAFAFA] disabled:opacity-60"
        >
          {t.album.image ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={t.album.image} alt="" className="h-12 w-12 shrink-0 rounded-[2px] object-cover" loading="lazy" />
          ) : (
            <span className="h-12 w-12 shrink-0 rounded-[2px] bg-[#EDEDED]" />
          )}
          <span className="min-w-0">
            <span className="block truncate text-[16px] font-semibold tracking-[-0.01em] text-black">{t.name}</span>
            <span className="block truncate text-[13px] text-[#6E6E73]">
              {t.artists.map((a) => a.name).join(", ")}
              {t.album.release_date ? `, ${t.album.release_date.slice(0, 4)}` : ""}
            </span>
          </span>
          {resolving === t.id && <Loader2 className="ml-auto h-4 w-4 shrink-0 animate-spin text-[#6E6E73]" />}
        </button>
        <a
          href={spotifyTrackUrl(t.id)}
          target="_blank"
          rel="noreferrer"
          className="shrink-0 text-[12px] text-[#9A9A9E] underline underline-offset-2 hover:text-black"
        >
          Spotify
        </a>
      </div>
      {resolveError?.id === t.id && (
        <p className="mt-1 text-[13px] text-black">
          {resolveError.text}
          {resolveError.busy && (
            <>
              {" "}
              <button type="button" onClick={() => void pickSpotify(t)} className="min-h-[32px] underline underline-offset-2">
                다시 시도
              </button>
            </>
          )}
        </p>
      )}
    </li>
  );

  const submit = (q: string) => {
    const v = q.trim();
    if (!v) return;
    if (v === query) search.reload();
    else setQuery(v);
  };

  return (
    <div className="relative">
      <section className={clsx("relative flex flex-col items-center px-4", showing ? "pt-16" : "min-h-[86svh] justify-center")}>
        {!showing && (
          <>
            <FloatingCovers songs={floating} spots={SPOTS} className="start-floating-covers hidden md:block" onPick={(s) => void pickPopularOrExample(s)} />
            <FloatingCovers songs={floating} spots={SPOTS_MOBILE} className="start-floating-covers md:hidden" onPick={(s) => void pickPopularOrExample(s)} />
          </>
        )}

        <h1 className="start-hero-title relative text-center text-[34px] font-bold leading-[1.08] tracking-[-0.04em] md:text-[56px]">
          <span className="block text-[#B4B4B8]">좋아하는 곡 하나로</span>
          <span className="block text-black">만든 사람을 따라 파고들기</span>
        </h1>

        <form
          className="start-search-form relative mt-8 flex w-full max-w-[460px] items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            submit(text);
          }}
        >
          <label htmlFor="q" className="sr-only">
            곡 제목과 가수
          </label>
          <input
            id="q"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={mobilePlaceholder ? "곡 제목 또는 가수" : "곡 제목과 가수 (예: 밤편지 아이유)"}
            autoComplete="off"
            enterKeyHint="search"
            className="h-12 min-w-0 flex-1 rounded-full bg-[#F2F2F2] px-5 text-[15px] text-black outline-none placeholder:text-[#9A9A9E] focus:ring-2 focus:ring-black"
          />
          <button
            type="submit"
            className="start-search-submit flex h-12 shrink-0 items-center gap-1.5 rounded-full bg-black px-5 text-[15px] font-semibold text-white"
          >
            {search.loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
            찾기
          </button>
        </form>

        {!showing && (
          <div className="start-examples-wrap relative mt-5 flex max-w-[520px] flex-col items-center gap-2">
            {examplesLabel && <p className="start-examples-label text-[12px] text-[#9A9A9E]">{examplesLabel}</p>}
            <div className="start-examples-chips flex flex-wrap justify-center gap-2">
            {[...examples.filter((e) => e.popular), ...examples.filter((e) => !e.popular)].map((e: StartExampleSong, i, all) => (
              <Fragment key={e.id}>
                {/* 인기곡 뒤에 기존 예시 곡이 이어지면 머리글 없이 줄을 나눈다 */}
                {i > 0 && !e.popular && all[i - 1].popular && <span aria-hidden className="basis-full" />}
              <button
                type="button"
                disabled={!!resolving}
                onClick={() => void pickPopularOrExample(e)}
                title={`${e.title} · ${e.artist}`}
                className="start-example-chip flex min-h-[44px] items-center gap-2 rounded-full border border-[#E5E5E5] bg-white py-1.5 pl-1.5 pr-4 text-[14px] text-black hover:border-black disabled:opacity-60"
              >
                <Cover
                  releaseGroupId={e.releaseGroupId}
                  fallback={e.cover}
                  preferDeezer
                  quiet
                  isrc={e.isrc}
                  title={e.title}
                  artist={e.artist}
                  className="h-8 w-8 shrink-0 rounded-full"
                />
                <span className="start-example-title">{e.title}</span>
                {resolving === e.id && <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#6E6E73]" />}
              </button>
              </Fragment>
            ))}
            </div>
          </div>
        )}
        {!showing && <MyFrequentSection onStartSong={onStart} />}
      </section>

      {showing && (
        <section className="mx-auto mt-8 w-full max-w-[460px] px-4">
          {search.loading && <p className="text-[14px] text-[#6E6E73]">찾는 중</p>}
          {search.error && (
            <p className="text-[14px] text-black">
              {search.error.message}{" "}
              <button type="button" onClick={search.reload} className="underline underline-offset-2">
                다시 찾기
              </button>
            </p>
          )}
          {search.data?.kind === "spotify" && (
            <>
              <div className="mb-2 flex items-baseline justify-between gap-2">
                <h2 className="text-[13px] text-[#6E6E73]">시작할 곡을 고르세요</h2>
                <span className="text-[11px] text-[#9A9A9E]">Spotify 검색 결과</span>
              </div>
              <ul className="divide-y divide-[#EFEFEF]">{search.data.matched.map(trackRow)}</ul>
              {search.data.others.length > 0 && (
                <details className="mt-2">
                  <summary className="min-h-[44px] cursor-pointer py-2 text-[13px] text-[#6E6E73] hover:text-black">
                    다른 결과 {search.data.others.length}곡
                  </summary>
                  <ul className="divide-y divide-[#EFEFEF]">{search.data.others.map(trackRow)}</ul>
                </details>
              )}
            </>
          )}
          {search.data?.kind === "mb" && search.data.hits.length === 0 && (
            <p className="text-[14px] text-[#6E6E73]">
              맞는 곡이 없어요. 제목과 가수를 함께 적어 보세요.
            </p>
          )}
          {search.data?.kind === "mb" && search.data.hits.length > 0 && (
            <>
              <h2 className="mb-2 text-[13px] text-[#6E6E73]">시작할 곡을 고르세요</h2>
              <ul className="divide-y divide-[#EFEFEF]">
                {search.data.hits.map((h) => (
                  <li key={h.id}>
                    <button
                      type="button"
                      onClick={() => onStart({ id: h.id, title: h.title, artist: h.artist })}
                      className="block min-h-[56px] w-full py-3 text-left hover:bg-[#FAFAFA]"
                    >
                      <span className="block text-[16px] font-semibold tracking-[-0.01em] text-black">{h.title}</span>
                      <span className="block text-[13px] text-[#6E6E73]">
                        {h.artist}
                        {h.firstReleaseDate ? `, ${h.firstReleaseDate.slice(0, 4)}` : ""}
                        {h.releaseTitle && h.releaseTitle !== h.title ? `, ${h.releaseTitle}` : ""}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
          <button
            type="button"
            onClick={() => {
              setQuery("");
              setText("");
            }}
            className="mt-4 min-h-[44px] text-[14px] text-[#6E6E73] underline underline-offset-2 hover:text-black"
          >
            처음 화면으로
          </button>
        </section>
      )}
    </div>
  );
}
