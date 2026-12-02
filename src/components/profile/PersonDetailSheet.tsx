"use client";
import { ExternalLink, Loader2, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Cover } from "@/components/swipe/Cover";
import { rememberSpotifyTrack } from "@/lib/deck";
import { MbError } from "@/lib/mb/client";
import { profileTracker, type PersonRoleFilter } from "@/lib/profile";
import { buildKeptSongLookup, loadPersonOtherSongs, type OtherSongItem } from "@/lib/profile/personWorks";
import { fetchPersonImage } from "@/lib/proxy";
import { resolveWithRetry } from "@/lib/startSearch";
import { PersonAvatar } from "./PersonAvatar";

export interface SelectedProfilePerson {
  id: string;
  name: string;
  roles: string[];
  keptSongs: number;
  image?: string | null;
  geniusId?: number;
  spotifyId?: string | null;
  spotifyUrl?: string | null;
  geniusUrl?: string | null;
  sampleSongId?: string;
  songs: Array<{
    id: string;
    title: string;
    artist: string;
    cover: string | null;
    releaseGroupId?: string | null;
    isrc?: string | null;
  }>;
}

export function PersonDetailSheet({
  person,
  allKeptSongs,
  roleFilter,
  signedIn,
  onClose,
  onStartSong,
  onDigPerson,
}: {
  person: SelectedProfilePerson | null;
  allKeptSongs: Array<{ id: string; title: string; artist: string; isrc?: string | null }>;
  roleFilter: PersonRoleFilter;
  signedIn: boolean;
  onClose: () => void;
  onStartSong: (songId: string) => void;
  onDigPerson: (p: SelectedProfilePerson) => void;
}) {
  const [links, setLinks] = useState<{
    image: string | null | undefined;
    spotifyId: string | null | undefined;
    spotifyUrl: string | null | undefined;
    geniusUrl: string | null | undefined;
  }>({
    image: undefined,
    spotifyId: undefined,
    spotifyUrl: undefined,
    geniusUrl: undefined,
  });

  const [otherLoading, setOtherLoading] = useState(false);
  const [otherSongs, setOtherSongs] = useState<OtherSongItem[]>([]);
  const [otherMode, setOtherMode] = useState<"maker" | "singer">("maker");
  const [resolvingId, setResolvingId] = useState<string | null>(null);

  const keptLookup = useMemo(() => buildKeptSongLookup(allKeptSongs), [allKeptSongs]);

  // ESC로 닫기
  useEffect(() => {
    if (!person) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [person, onClose]);

  // 인물 외부 링크·사진 보충 조회 (/api/person)
  useEffect(() => {
    if (!person) return;
    setLinks({
      image: person.image,
      spotifyId: person.spotifyId,
      spotifyUrl: person.spotifyUrl,
      geniusUrl: person.geniusUrl,
    });
    if (person.spotifyUrl !== undefined || person.geniusUrl !== undefined) return;

    let cancelled = false;
    fetchPersonImage({ name: person.name, geniusId: person.geniusId })
      .then((res) => {
        if (cancelled) return;
        setLinks({
          image: res.image,
          spotifyId: res.spotifyId ?? null,
          spotifyUrl: res.spotifyUrl ?? null,
          geniusUrl: res.geniusUrl ?? null,
        });
        if (signedIn) {
          profileTracker.setPersonImage(person.id, res.image, {
            spotifyId: res.spotifyId ?? null,
            spotifyUrl: res.spotifyUrl ?? null,
            geniusUrl: res.geniusUrl ?? null,
          });
        }
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, [person, signedIn]);

  // "다른 곡" 목록 조회 (만든 사람 → 색인 p/ 대표 녹음, 가수 → Spotify 검색)
  useEffect(() => {
    if (!person) return;
    let cancelled = false;
    setOtherLoading(true);
    setOtherSongs([]);

    const preferMode = roleFilter === "singer" ? "singer" : roleFilter === "maker" ? "maker" : undefined;
    loadPersonOtherSongs(
      {
        id: person.id,
        name: person.name,
        roles: person.roles,
        spotifyId: links.spotifyId ?? person.spotifyId,
      },
      keptLookup,
      preferMode,
    )
      .then((res) => {
        if (cancelled) return;
        setOtherMode(res.mode);
        setOtherSongs(res.items);
      })
      .catch(() => {
        if (!cancelled) setOtherSongs([]);
      })
      .finally(() => {
        if (!cancelled) setOtherLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [person, links.spotifyId, keptLookup, roleFilter]);

  if (!person) return null;

  const displayImage = links.image !== undefined ? links.image : person.image;
  const spUrl = links.spotifyUrl ?? person.spotifyUrl ?? null;
  const gnUrl = links.geniusUrl ?? person.geniusUrl ?? null;

  const pickOtherSong = async (it: OtherSongItem) => {
    if (resolvingId) return;
    if (it.kind === "mb" || !it.spTrack) {
      onStartSong(it.id);
      return;
    }
    setResolvingId(it.id);
    rememberSpotifyTrack(it.spTrack);
    try {
      const r = await resolveWithRetry(it.spTrack);
      onStartSong(r ? r.id : `sp:${it.spTrack.id}`);
    } catch (e) {
      if (e instanceof MbError && e.status === 503) {
        onStartSong(`sp:${it.spTrack.id}`);
      } else {
        onStartSong(`sp:${it.spTrack.id}`);
      }
    } finally {
      setResolvingId(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-end md:items-stretch">
      {/* 반투명 배경 */}
      <button
        type="button"
        aria-label="패널 닫기"
        onClick={onClose}
        className="fixed inset-0 bg-black/35"
      />

      {/* 넓은 화면: 오른쪽 고정 패널 / 모바일: 아래에서 올라오는 시트 */}
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={`${person.name} 상세 정보`}
        className="relative z-10 flex max-h-[86svh] w-full flex-col overflow-hidden rounded-t-[16px] border-t-2 border-black bg-white md:h-full md:max-h-none md:max-w-[420px] md:rounded-none md:border-l-2 md:border-t-0"
      >
        {/* 상단 요약 */}
        <div className="flex items-start justify-between gap-3 border-b border-[#E5E5E5] px-5 py-4">
          <div className="flex min-w-0 items-center gap-3">
            <PersonAvatar name={person.name} image={displayImage} size={52} />
            <div className="min-w-0">
              <h3 className="truncate text-[19px] font-bold tracking-[-0.025em] text-black">{person.name}</h3>
              <p className="mt-0.5 truncate text-[13px] text-[#6E6E73]">{person.roles.join(" · ")}</p>
              <p className="mt-0.5 text-[13px] font-semibold text-black tabular-nums">
                담은 곡 {person.keptSongs}곡
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="닫기"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[#6E6E73] hover:bg-[#F2F2F4] hover:text-black"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* 액션 버튼 줄: 이 사람으로 디깅 + Spotify 프로필(있을 때) + Genius(있을 때) */}
        <div className="flex flex-wrap items-center gap-2 border-b border-[#EFEFEF] px-5 py-3">
          <button
            type="button"
            onClick={() => onDigPerson(person)}
            className="min-h-[36px] rounded-full bg-black px-4 text-[13px] font-semibold text-white"
          >
            이 사람으로 디깅
          </button>
          {spUrl && (
            <a
              href={spUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex min-h-[36px] items-center gap-1 rounded-full border border-[#D4D4D4] bg-white px-3.5 text-[13px] font-medium text-black hover:border-black"
            >
              Spotify 프로필 <ExternalLink className="h-3.5 w-3.5" />
            </a>
          )}
          {gnUrl && (
            <a
              href={gnUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex min-h-[36px] items-center gap-1 rounded-full border border-[#D4D4D4] bg-white px-3.5 text-[13px] font-medium text-black hover:border-black"
            >
              Genius <ExternalLink className="h-3.5 w-3.5" />
            </a>
          )}
        </div>

        {/* 본문 스크롤 영역 */}
        <div className="flex-1 space-y-6 overflow-y-auto px-5 py-4">
          {/* 1. 내가 담은 곡 */}
          <section aria-label="내가 담은 곡">
            <h4 className="text-[13px] font-bold text-black">
              내가 담은 곡 <span className="font-normal text-[#6E6E73] tabular-nums">{person.songs.length}</span>
            </h4>
            {person.songs.length === 0 ? (
              <p className="mt-2 text-[13px] text-[#9A9A9E]">이 사람이 참여한 담은 곡이 아직 없어요</p>
            ) : (
              <ul className="mt-2 divide-y divide-[#F2F2F4]">
                {person.songs.map((s) => (
                  <li key={s.id} className="py-2">
                    <button
                      type="button"
                      onClick={() => onStartSong(s.id)}
                      className="flex w-full items-center gap-3 text-left hover:opacity-75"
                    >
                      <Cover
                        releaseGroupId={s.releaseGroupId ?? undefined}
                        isrc={s.isrc ?? undefined}
                        fallback={s.cover ?? undefined}
                        title={s.title}
                        artist={s.artist}
                        className="h-10 w-10 shrink-0 rounded-[2px]"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[14px] font-semibold text-black">{s.title}</span>
                        <span className="block truncate text-[12px] text-[#6E6E73]">{s.artist}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* 2. 다른 곡 */}
          <section aria-label="다른 곡">
            <div className="flex items-baseline justify-between gap-2">
              <h4 className="text-[13px] font-bold text-black">다른 곡</h4>
              <span className="text-[11px] text-[#9A9A9E]">
                {otherMode === "singer" ? "Spotify 아티스트 곡" : "MusicBrainz 작품 색인"}
              </span>
            </div>
            {otherLoading ? (
              <p className="mt-3 flex items-center gap-2 text-[13px] text-[#6E6E73]">
                <Loader2 className="h-4 w-4 animate-spin" /> 다른 곡을 불러오는 중
              </p>
            ) : otherSongs.length === 0 ? (
              <p className="mt-2 text-[13px] text-[#9A9A9E]">표시할 다른 곡을 찾지 못했어요</p>
            ) : (
              <ul className="mt-2 divide-y divide-[#F2F2F4]">
                {otherSongs.map((it) => (
                  <li key={it.id} className="py-2">
                    <button
                      type="button"
                      disabled={!!resolvingId}
                      onClick={() => void pickOtherSong(it)}
                      className="flex w-full items-center gap-3 text-left hover:opacity-75 disabled:opacity-50"
                    >
                      <Cover
                        isrc={it.isrc ?? undefined}
                        fallback={it.cover ?? undefined}
                        preferDeezer
                        title={it.title}
                        artist={it.artist}
                        className="h-10 w-10 shrink-0 rounded-[2px]"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5">
                          <span className="truncate text-[14px] font-semibold text-black">{it.title}</span>
                          {it.alreadyKept && (
                            <span className="shrink-0 rounded-full border border-black px-1.5 py-0.5 text-[10px] font-semibold leading-none text-black">
                              담은 곡
                            </span>
                          )}
                        </span>
                        <span className="block truncate text-[12px] text-[#6E6E73]">
                          {it.artist}
                          {it.year ? ` · ${it.year}` : ""}
                        </span>
                      </span>
                      {resolvingId === it.id && <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#6E6E73]" />}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </aside>
    </div>
  );
}
