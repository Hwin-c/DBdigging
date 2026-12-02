"use client";
import clsx from "clsx";
import { ChevronDown, Loader2, RefreshCw, X } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { SourceFooter } from "@/components/dig/SourceFooter";
import { Cover } from "@/components/swipe/Cover";
import { loadNote, loadShowKeptSetting, saveNote, type NoteItem } from "@/lib/note";
import {
  buildProfileHeadline,
  computeEasyPeople,
  computeNetworkMetrics,
  computeTopLists,
  dedupeAlbumCovers,
  deleteAllUserData,
  flushProfileBatch,
  formatPlayDuration,
  longestSessionPath,
  mergeNoteItemsIntoProfile,
  mostFocusedPerson,
  playTrackedSince,
  profileSongsToNoteItems,
  profileTracker,
  recalculateProfile,
  recordUnkeepSong,
  signInWithGoogle,
  type EasyPersonRow,
  type GraphPersonNode,
  type PersonRoleFilter,
  type RankedPerson,
} from "@/lib/profile";
import { buildPersonDigHref } from "@/lib/profile/nav";
import { fetchPersonImage } from "@/lib/proxy";
import { AuthMenu, useProfileSnapshot } from "./AuthMenu";
import { CreditMap } from "./CreditMap";
import { PersonAvatar } from "./PersonAvatar";
import { PersonDetailSheet, type SelectedProfilePerson } from "./PersonDetailSheet";
import { SummaryCard } from "./SummaryCard";

const ROLE_FILTERS: Array<{ id: PersonRoleFilter; label: string }> = [
  { id: "all", label: "전체" },
  { id: "maker", label: "만든 사람" },
  { id: "singer", label: "부른 사람" },
];

function personEvidence(p: { keptSongs: number; playMs: number }): string {
  const parts: string[] = [];
  if (p.keptSongs > 0) parts.push(`담은 곡 ${p.keptSongs}곡`);
  if (p.playMs >= 1000) parts.push(formatPlayDuration(p.playMs));
  return parts.join(" · ") || "탐색 기록";
}

function songEvidence(s: { likes: number; fromLegacyNote?: boolean; playMs: number; replays: number }): string {
  const parts: string[] = [];
  if (s.likes >= 2) parts.push(`좋아요 ${s.likes}`);
  else parts.push("담은 곡");
  if (s.playMs >= 1000) parts.push(formatPlayDuration(s.playMs));
  else if (s.fromLegacyNote) parts.push("재생 기록 없음");
  if (s.replays > 0) parts.push(`다시 들음 ${s.replays}회`);
  return parts.join(" · ");
}

export function MeView() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const paramTab = searchParams.get("tab");

  const { authReady, loadingRemote, user, state } = useProfileSnapshot();
  const [activeTab, setActiveTab] = useState<"profile" | "note">(() => (paramTab === "note" ? "note" : "profile"));
  const [viewMode, setViewMode] = useState<"easy" | "map">("easy");
  const [roleFilter, setRoleFilter] = useState<PersonRoleFilter>("maker");
  const [selectedPersonId, setSelectedPersonId] = useState<string | null>(null);
  const [browserNote, setBrowserNote] = useState<NoteItem[]>([]);
  const [recalcBusy, setRecalcBusy] = useState(false);
  const [recalcMessage, setRecalcMessage] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (paramTab === "note") setActiveTab("note");
    else if (paramTab === "profile") setActiveTab("profile");
  }, [paramTab]);

  // 화면 진입 시 브라우저 노트 로드 + 대기 중인 프로필 재생·이벤트 묶음 즉시 반영
  useEffect(() => {
    setBrowserNote(loadNote());
    void flushProfileBatch();
  }, []);

  // 비로그인 상태에서는 브라우저 노트(dig:note)와 익명 프로필 상태를 합쳐 읽기 전용 프로필로 보여 준다
  const effectiveState = useMemo(() => {
    if (user) return state;
    if (browserNote.length === 0) return state;
    return mergeNoteItemsIntoProfile(state, browserNote, { force: true }).state;
  }, [user, state, browserNote]);

  const showKeptInDig = user
    ? !!effectiveState.settings?.showKeptInDig
    : (effectiveState.settings?.showKeptInDig ?? loadShowKeptSetting());

  const headline = useMemo(() => buildProfileHeadline(effectiveState), [effectiveState]);
  const allEasyPeople = useMemo(() => computeEasyPeople(effectiveState, 60, "all"), [effectiveState]);
  const easyPeople = useMemo(() => computeEasyPeople(effectiveState, 30, roleFilter), [effectiveState, roleFilter]);
  const top = useMemo(() => computeTopLists(effectiveState, 5), [effectiveState]);
  const metrics = useMemo(() => computeNetworkMetrics(effectiveState, 5), [effectiveState]);
  const noteItems = useMemo(
    () => (user ? profileSongsToNoteItems(effectiveState) : browserNote),
    [user, effectiveState, browserNote],
  );
  const longestPath = useMemo(() => longestSessionPath(effectiveState), [effectiveState]);
  const topFocused = useMemo(() => mostFocusedPerson(effectiveState), [effectiveState]);
  const playMeta = useMemo(() => playTrackedSince(effectiveState), [effectiveState]);

  const selectedPerson: SelectedProfilePerson | null = useMemo(() => {
    if (!selectedPersonId) return null;
    const rawId = selectedPersonId.startsWith("p:") ? selectedPersonId.slice(2) : selectedPersonId;
    const fromAll = allEasyPeople.find((p) => p.id === rawId);
    if (fromAll) return fromAll;
    const pDoc = effectiveState.people[rawId];
    if (!pDoc) return null;
    return {
      id: pDoc.id,
      name: pDoc.name,
      roles: pDoc.roles,
      keptSongs: pDoc.keptSongs,
      image: pDoc.image,
      geniusId: pDoc.geniusId,
      spotifyId: pDoc.spotifyId,
      spotifyUrl: pDoc.spotifyUrl,
      geniusUrl: pDoc.geniusUrl,
      songs: [],
    };
  }, [selectedPersonId, allEasyPeople, effectiveState.people]);

  // 로그인 시 상위 인물(최대 30명) 사진·외부 프로필 주소를 1회 조회해 users/{uid}/people에 저장
  const requestedImagesRef = useRef<{ uid: string | null; ids: Set<string> }>({
    uid: null,
    ids: new Set(),
  });

  useEffect(() => {
    if (!user || loadingRemote) return;
    if (requestedImagesRef.current.uid !== user.uid) {
      requestedImagesRef.current = { uid: user.uid, ids: new Set() };
    }
    const candidates: Array<{ id: string; name: string; geniusId?: number }> = [];
    const seen = new Set<string>();
    for (const p of [...easyPeople, ...top.makers, ...top.singers]) {
      if (seen.has(p.id)) continue;
      seen.add(p.id);
      candidates.push({ id: p.id, name: p.name, geniusId: p.geniusId });
      if (candidates.length >= 30) break;
    }

    const toFetch = candidates.filter((p) => {
      const saved = state.people[p.id];
      const hasImgAndLinks = saved?.image !== undefined && saved?.spotifyUrl !== undefined;
      if (hasImgAndLinks) return false;
      if (requestedImagesRef.current.ids.has(p.id)) return false;
      return true;
    });
    if (toFetch.length === 0) return;

    for (const p of toFetch) requestedImagesRef.current.ids.add(p.id);

    let cancelled = false;
    (async () => {
      const CONCURRENCY = 3;
      for (let i = 0; i < toFetch.length; i += CONCURRENCY) {
        if (cancelled) return;
        const chunk = toFetch.slice(i, i + CONCURRENCY);
        await Promise.all(
          chunk.map(async (p) => {
            try {
              const res = await fetchPersonImage({ name: p.name, geniusId: p.geniusId });
              if (!cancelled) {
                profileTracker.setPersonImage(p.id, res.image, {
                  spotifyId: res.spotifyId ?? null,
                  spotifyUrl: res.spotifyUrl ?? null,
                  geniusUrl: res.geniusUrl ?? null,
                });
              }
            } catch {
              // 중계 서버 미배포·일시 네트워크 실패 시 고정 저장하지 않고 다음 방문 때 재시도
            }
          }),
        );
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [user, loadingRemote, easyPeople, top.makers, top.singers, state.people]);

  const startWithPerson = async (p: RankedPerson | GraphPersonNode | EasyPersonRow | SelectedProfilePerson) => {
    const id = "rawId" in p ? p.rawId : p.id;
    const href = await buildPersonDigHref({
      id,
      name: p.name,
      roles: p.roles,
      sampleSongId: p.sampleSongId,
    });
    setSelectedPersonId(null);
    if (href) router.push(href);
    else router.push("/");
  };

  const startWithSong = (songId: string) => {
    setSelectedPersonId(null);
    router.push(`/?dig=${encodeURIComponent(songId)}`);
  };

  const handleRemoveNoteItem = (songId: string) => {
    if (user) {
      profileTracker.unkeep(songId);
      return;
    }
    setBrowserNote((prev) => {
      const next = prev.filter((x) => x.id !== songId);
      saveNote(next);
      return next;
    });
    // 익명 프로필 상태에서도 kept 해제
    profileTracker.unkeep(songId);
    void recordUnkeepSong;
  };

  const handleRecalculate = async () => {
    setRecalcBusy(true);
    setRecalcMessage(null);
    try {
      const res = await recalculateProfile();
      setRecalcMessage(`담은 곡 ${res.kept}곡 · 크레딧 인물 ${res.people}명 기준으로 다시 계산했어요`);
    } finally {
      setRecalcBusy(false);
    }
  };

  const switchTab = (tab: "profile" | "note") => {
    setActiveTab(tab);
    router.replace(tab === "note" ? "/me?tab=note" : "/me", { scroll: false });
  };

  return (
    <div className="min-h-screen bg-white text-black">
      <header className="mx-auto flex h-14 w-full max-w-[760px] items-center justify-between px-4">
        <button
          type="button"
          onClick={() => router.push("/")}
          className="text-[17px] font-bold tracking-[-0.03em]"
        >
          디비디깅
        </button>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => router.push("/")}
            className="min-h-[38px] rounded-full px-3 text-[13px] text-[#6E6E73] hover:text-black"
          >
            디깅하러 가기
          </button>
          <AuthMenu currentPath="/me" />
        </div>
      </header>

      <main className="mx-auto w-full max-w-[760px] px-4 pb-12 pt-6">
        {(!authReady || loadingRemote) && (
          <div className="flex min-h-[50svh] flex-col items-center justify-center gap-2 text-[#6E6E73]">
            <Loader2 className="h-5 w-5 animate-spin" />
            <p className="text-[14px]">내 음악 프로필을 불러오는 중</p>
          </div>
        )}

        {authReady && !loadingRemote && (
          <div className="space-y-10">
            {/* 비로그인 안내 배너 */}
            {!user && (
              <section className="flex flex-wrap items-center justify-between gap-3 rounded-[4px] border border-black bg-[#FAFAFB] px-4 py-3.5">
                <p className="text-[14px] font-medium text-black">
                  로그인하면 기기와 상관없이 이어서 볼 수 있어요
                </p>
                <button
                  type="button"
                  onClick={() => void signInWithGoogle()}
                  className="min-h-[38px] shrink-0 rounded-full bg-black px-4 text-[13px] font-semibold text-white"
                >
                  Google로 로그인
                </button>
              </section>
            )}

            {/* 머리글 + 한 문장 요약 + 탭 전환 + 디깅 설정 + 프로필 다시 계산 */}
            <section className="border-b border-[#E5E5E5] pb-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h1 className="text-[28px] font-bold tracking-[-0.035em] md:text-[34px]">
                    {user?.name ? `${user.name}의 음악 프로필` : "내 음악 프로필"}
                  </h1>
                  <p className="mt-1.5 text-[16px] font-medium tracking-[-0.015em] text-black">
                    {headline ?? "마음에 드는 곡을 담으면 누구를 중심으로 모여 있는지 한눈에 정리돼요"}
                  </p>
                </div>
                {user && (
                  <button
                    type="button"
                    disabled={recalcBusy}
                    onClick={() => void handleRecalculate()}
                    className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-full border border-[#D4D4D4] bg-white px-3.5 text-[12px] font-medium text-[#444] hover:border-black hover:text-black disabled:opacity-50"
                  >
                    <RefreshCw className={clsx("h-3.5 w-3.5", recalcBusy && "animate-spin")} />
                    프로필 다시 계산
                  </button>
                )}
              </div>

              {recalcMessage && (
                <p role="status" className="mt-2 text-[12px] text-[#6E6E73]">
                  {recalcMessage}
                </p>
              )}

              {/* 탭 + "이미 담은 곡도 디깅에 보여주기" 설정 스위치 */}
              <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
                <div role="tablist" aria-label="프로필 영역 선택" className="flex gap-2">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === "profile"}
                    onClick={() => switchTab("profile")}
                    className={clsx(
                      "min-h-[38px] rounded-full px-4 text-[14px] font-semibold",
                      activeTab === "profile"
                        ? "bg-black text-white"
                        : "border border-[#E5E5E5] bg-white text-[#6E6E73] hover:border-black hover:text-black",
                    )}
                  >
                    프로필
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === "note"}
                    onClick={() => switchTab("note")}
                    className={clsx(
                      "min-h-[38px] rounded-full px-4 text-[14px] font-semibold tabular-nums",
                      activeTab === "note"
                        ? "bg-black text-white"
                        : "border border-[#E5E5E5] bg-white text-[#6E6E73] hover:border-black hover:text-black",
                    )}
                  >
                    디깅 노트 {noteItems.length}
                  </button>
                </div>

                <label className="inline-flex cursor-pointer select-none items-center gap-2 text-[13px] text-[#444]">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={showKeptInDig}
                    aria-label="이미 담은 곡도 디깅에 보여주기"
                    onClick={() => profileTracker.setShowKeptInDig(!showKeptInDig)}
                    className={clsx(
                      "relative inline-flex h-6 w-10 shrink-0 items-center rounded-full border transition-colors",
                      showKeptInDig ? "border-black bg-black" : "border-[#D4D4D4] bg-[#E5E5EA]",
                    )}
                  >
                    <span
                      className={clsx(
                        "inline-block h-4 w-4 rounded-full bg-white transition-transform",
                        showKeptInDig ? "translate-x-5" : "translate-x-0.5",
                      )}
                    />
                  </button>
                  <span>이미 담은 곡도 디깅에 보여주기</span>
                </label>
              </div>
            </section>

            {/* 디깅 노트 탭: 담은 곡 표지 격자 */}
            {activeTab === "note" && (
              <section aria-label="디깅 노트">
                {noteItems.length === 0 ? (
                  <div className="flex min-h-[220px] flex-col items-center justify-center rounded-[4px] border border-[#E5E5E5] bg-[#FAFAFB] px-6 py-10 text-center">
                    <p className="text-[16px] font-semibold text-black">아직 담은 곡이 없어요</p>
                    <p className="mt-1 text-[13px] text-[#6E6E73]">
                      카드를 오른쪽으로 넘겨 담으면 {user ? "내 계정의 디깅 노트에" : "이 브라우저의 디깅 노트에"} 차곡차곡 모입니다
                    </p>
                    <button
                      type="button"
                      onClick={() => router.push("/")}
                      className="mt-4 min-h-[40px] rounded-full bg-black px-5 text-[13px] font-semibold text-white"
                    >
                      곡 디깅하러 가기
                    </button>
                  </div>
                ) : (
                  <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4">
                    {noteItems.map((it) => {
                      const likes = Math.max(1, it.likes ?? 1);
                      return (
                        <li key={it.id} className="group relative flex flex-col">
                          <div className="relative aspect-square w-full overflow-hidden rounded-[3px] border border-[#E5E5E5] bg-[#EDEDED]">
                            <button
                              type="button"
                              onClick={() => startWithSong(it.id)}
                              aria-label={`${it.title} (${it.artist}) 디깅 시작`}
                              className="block h-full w-full text-left"
                            >
                              <Cover
                                releaseGroupId={it.releaseGroupId}
                                isrc={it.isrc}
                                fallback={it.cover}
                                title={it.title}
                                artist={it.artist}
                                size={500}
                                className="h-full w-full"
                              />
                            </button>
                            {likes >= 2 && (
                              <span className="pointer-events-none absolute bottom-1.5 left-1.5 rounded-full bg-black/80 px-2 py-0.5 text-[11px] font-semibold text-white tabular-nums">
                                좋아요 {likes}
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={() => handleRemoveNoteItem(it.id)}
                              aria-label={`${it.title} 디깅 노트에서 지우기`}
                              className="absolute right-1.5 top-1.5 flex h-7 w-7 items-center justify-center rounded-full bg-black/75 text-white opacity-90 hover:bg-black md:opacity-0 md:group-hover:opacity-100 md:focus:opacity-100"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                          <button
                            type="button"
                            onClick={() => startWithSong(it.id)}
                            className="mt-2 min-w-0 text-left"
                          >
                            <span className="block truncate text-[14px] font-semibold text-black">{it.title}</span>
                            <span className="block truncate text-[12px] text-[#6E6E73]">{it.artist}</span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            )}

            {/* 프로필 탭 */}
            {activeTab === "profile" && (
              <div className="space-y-12">
                {/* 1. 내 음악 속 사람들: [전체 | 만든 사람(기본) | 부른 사람] + 쉽게 보기 / 연결 지도 */}
                <section aria-labelledby="heading-people">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <h2 id="heading-people" className="text-[20px] font-bold tracking-[-0.025em]">
                      내 음악 속 사람들
                    </h2>
                    <div role="radiogroup" aria-label="보기 방식" className="inline-flex rounded-full bg-[#F2F2F4] p-1">
                      <button
                        type="button"
                        role="radio"
                        aria-checked={viewMode === "easy"}
                        onClick={() => setViewMode("easy")}
                        className={clsx(
                          "min-h-[32px] rounded-full px-3.5 text-[13px]",
                          viewMode === "easy"
                            ? "bg-white font-semibold text-black shadow-[0_1px_2px_rgba(0,0,0,0.1)]"
                            : "text-[#6E6E73] hover:text-black",
                        )}
                      >
                        쉽게 보기
                      </button>
                      <button
                        type="button"
                        role="radio"
                        aria-checked={viewMode === "map"}
                        onClick={() => setViewMode("map")}
                        className={clsx(
                          "min-h-[32px] rounded-full px-3.5 text-[13px]",
                          viewMode === "map"
                            ? "bg-white font-semibold text-black shadow-[0_1px_2px_rgba(0,0,0,0.1)]"
                            : "text-[#6E6E73] hover:text-black",
                        )}
                      >
                        연결 지도
                      </button>
                    </div>
                  </div>

                  {/* 역할 필터: 전체 | 만든 사람(기본) | 부른 사람 */}
                  <div role="radiogroup" aria-label="역할 필터" className="mb-4 flex flex-wrap gap-1.5">
                    {ROLE_FILTERS.map((rf) => (
                      <button
                        key={rf.id}
                        type="button"
                        role="radio"
                        aria-checked={roleFilter === rf.id}
                        onClick={() => setRoleFilter(rf.id)}
                        className={clsx(
                          "min-h-[34px] rounded-full border px-3.5 text-[13px]",
                          roleFilter === rf.id
                            ? "border-black bg-black font-semibold text-white"
                            : "border-[#E5E5E5] bg-white text-[#6E6E73] hover:border-black hover:text-black",
                        )}
                      >
                        {rf.label}
                      </button>
                    ))}
                  </div>

                  {viewMode === "easy" ? (
                    easyPeople.length === 0 ? (
                      <div className="flex min-h-[200px] flex-col items-center justify-center rounded-[4px] border border-[#E5E5E5] bg-[#FAFAFB] px-6 py-10 text-center">
                        <p className="text-[16px] font-semibold text-black">
                          {noteItems.length === 0 ? "아직 담은 곡이 없어요" : "이 분류에 해당하는 사람이 아직 없어요"}
                        </p>
                        <p className="mt-1 text-[13px] text-[#6E6E73]">
                          {noteItems.length === 0
                            ? "마음에 드는 곡을 담으면 누가 그 곡들을 만들거나 불렀는지 표지와 함께 모입니다"
                            : "다른 역할 필터를 고르거나 새 곡을 더 담아 보세요"}
                        </p>
                        {noteItems.length === 0 && (
                          <button
                            type="button"
                            onClick={() => router.push("/")}
                            className="mt-4 min-h-[40px] rounded-full bg-black px-5 text-[13px] font-semibold text-white"
                          >
                            곡 디깅하러 가기
                          </button>
                        )}
                      </div>
                    ) : (
                      <ul className="divide-y divide-[#EFEFEF] border-y border-[#E5E5E5]">
                        {easyPeople.map((p) => {
                          const uniqueAlbumSongs = dedupeAlbumCovers(p.songs, 6);
                          return (
                            <li
                              key={p.id}
                              className="flex flex-col gap-3 py-3.5 sm:flex-row sm:items-center sm:justify-between"
                            >
                              <button
                                type="button"
                                onClick={() => setSelectedPersonId(p.id)}
                                className="flex min-w-0 items-center gap-3 text-left hover:opacity-80"
                              >
                                <PersonAvatar name={p.name} image={p.image} size={44} />
                                <div className="min-w-0">
                                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                                    <span className="truncate text-[15px] font-bold text-black">{p.name}</span>
                                    <span className="text-[12px] text-[#6E6E73]">{p.roles.join(" · ")}</span>
                                  </div>
                                  <p className="mt-0.5 text-[13px] font-medium text-[#444] tabular-nums">
                                    담은 곡 {p.keptSongs}곡
                                  </p>
                                </div>
                              </button>

                              {/* 표지 띠: 같은 앨범(cover URL 또는 releaseGroupId)은 한 장만, 최대 6장 */}
                              <div className="flex shrink-0 items-center gap-1.5 pl-[56px] sm:pl-0">
                                {uniqueAlbumSongs.map((s) => (
                                  <button
                                    key={s.id}
                                    type="button"
                                    title={`${s.title} — ${s.artist}`}
                                    aria-label={`${s.title} (${s.artist}) 디깅 시작`}
                                    onClick={() => startWithSong(s.id)}
                                    className="relative h-11 w-11 shrink-0 overflow-hidden rounded-[2px] border border-[#E5E5E5] hover:border-black"
                                  >
                                    <Cover
                                      releaseGroupId={s.releaseGroupId ?? undefined}
                                      isrc={s.isrc ?? undefined}
                                      fallback={s.cover ?? undefined}
                                      title={s.title}
                                      artist={s.artist}
                                      className="h-full w-full"
                                    />
                                  </button>
                                ))}
                                {p.songs.length > uniqueAlbumSongs.length && (
                                  <button
                                    type="button"
                                    onClick={() => setSelectedPersonId(p.id)}
                                    className="pl-1 text-[12px] text-[#6E6E73] tabular-nums hover:text-black"
                                  >
                                    +{p.songs.length - uniqueAlbumSongs.length}
                                  </button>
                                )}
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    )
                  ) : user ? (
                    <CreditMap
                      state={effectiveState}
                      roleFilter={roleFilter}
                      onPickPerson={(p) => void startWithPerson(p)}
                      onOpenPersonPanel={(p) => setSelectedPersonId(p.rawId)}
                      onPickSong={startWithSong}
                      onGoDig={() => router.push("/")}
                    />
                  ) : (
                    <div className="flex min-h-[220px] flex-col items-center justify-center rounded-[4px] border border-[#E5E5E5] bg-[#FAFAFB] px-6 py-10 text-center">
                      <p className="text-[16px] font-semibold text-black">
                        연결 지도는 로그인 후 전체 기능으로 볼 수 있어요
                      </p>
                      <p className="mt-1 text-[13px] text-[#6E6E73]">
                        로그인하면 기존 브라우저 노트가 자동으로 계정에 합쳐지고 크레딧 연결 지도가 그려집니다
                      </p>
                      <button
                        type="button"
                        onClick={() => void signInWithGoogle()}
                        className="mt-4 min-h-[40px] rounded-full bg-black px-5 text-[13px] font-semibold text-white"
                      >
                        Google로 로그인
                      </button>
                    </div>
                  )}

                  {/* 접힌 영역: 네트워크로 보면 */}
                  {user && noteItems.length > 0 && (
                    <details className="group mt-4 rounded-[4px] border border-[#E5E5E5] bg-[#FAFAFB]">
                      <summary className="flex cursor-pointer list-none items-center justify-between px-4 py-3 text-[14px] font-semibold text-black [&::-webkit-details-marker]:hidden">
                        <span>네트워크로 보면</span>
                        <ChevronDown className="h-4 w-4 text-[#6E6E73] transition-transform group-open:rotate-180" />
                      </summary>
                      <div className="grid gap-5 border-t border-[#E5E5E5] bg-white p-4 md:grid-cols-3">
                        <div>
                          <h3 className="text-[13px] font-bold text-black">연결 수(in-degree) 상위</h3>
                          <p className="mt-0.5 text-[12px] leading-relaxed text-[#6E6E73]">
                            내가 담은 곡에 가장 많이 참여한 사람이에요.
                          </p>
                          {metrics.topDegree.length === 0 ? (
                            <p className="mt-2 text-[12px] text-[#9A9A9E]">아직 집계된 인물이 없어요</p>
                          ) : (
                            <ul className="mt-2 space-y-1 text-[13px]">
                              {metrics.topDegree.map((d) => (
                                <li key={d.id} className="flex items-baseline justify-between gap-2">
                                  <button
                                    type="button"
                                    onClick={() => setSelectedPersonId(d.id)}
                                    className="truncate font-medium text-black hover:underline"
                                  >
                                    {d.name}
                                  </button>
                                  <span className="shrink-0 text-[12px] text-[#6E6E73] tabular-nums">
                                    {d.keptSongs}곡
                                  </span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>

                        <div>
                          <h3 className="text-[13px] font-bold text-black">다리 역할</h3>
                          <p className="mt-0.5 text-[12px] leading-relaxed text-[#6E6E73]">
                            서로 다른 가수의 곡을 크레딧으로 이어 주는 사람이에요.
                          </p>
                          {metrics.bridges.length === 0 ? (
                            <p className="mt-2 text-[12px] text-[#9A9A9E]">
                              아직 두 가수 이상을 이어 주는 만든 사람이 없어요
                            </p>
                          ) : (
                            <ul className="mt-2 space-y-1.5 text-[13px]">
                              {metrics.bridges.map((b) => (
                                <li key={b.id}>
                                  <div className="flex items-baseline justify-between gap-2">
                                    <button
                                      type="button"
                                      onClick={() => setSelectedPersonId(b.id)}
                                      className="truncate font-medium text-black hover:underline"
                                    >
                                      {b.name}
                                    </button>
                                    <span className="shrink-0 text-[12px] text-[#6E6E73] tabular-nums">
                                      가수 {b.singerCount}명 연결
                                    </span>
                                  </div>
                                  <p className="truncate text-[11px] text-[#9A9A9E]">{b.singers.join(" · ")}</p>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>

                        <div>
                          <h3 className="text-[13px] font-bold text-black">묶음 수</h3>
                          <p className="mt-0.5 text-[12px] leading-relaxed text-[#6E6E73]">
                            담은 곡과 만든 사람이 크레딧으로 연결된 덩어리 개수예요.
                          </p>
                          <p className="mt-2.5 text-[22px] font-bold tracking-[-0.02em] text-black tabular-nums">
                            {metrics.componentCount}개 묶음
                          </p>
                          <p className="mt-0.5 text-[12px] text-[#6E6E73]">
                            담은 곡 {noteItems.length}곡 기준
                          </p>
                        </div>
                      </div>
                    </details>
                  )}
                </section>

                {/* 2. My Top 5 (로그인 시 전체 기능, 곡은 likes → 재생 시간 → 다시 듣기 순) */}
                {user ? (
                  <section aria-labelledby="heading-top5">
                    <h2 id="heading-top5" className="text-[20px] font-bold tracking-[-0.025em]">
                      자주 만난 사람과 곡 Top 5
                    </h2>
                    <div className="mt-4 grid gap-6 md:grid-cols-3">
                      {/* 만든 사람 */}
                      <div className="border-t border-black pt-3">
                        <h3 className="text-[14px] font-semibold text-black">만든 사람</h3>
                        {top.makers.length === 0 ? (
                          <p className="mt-2 text-[13px] text-[#9A9A9E]">아직 담은 곡 크레딧이 없어요</p>
                        ) : (
                          <ol className="mt-2.5 divide-y divide-[#EFEFEF]">
                            {top.makers.map((p, idx) => (
                              <li key={p.id} className="py-2">
                                <button
                                  type="button"
                                  onClick={() => setSelectedPersonId(p.id)}
                                  className="flex w-full items-center gap-2.5 text-left hover:opacity-75"
                                >
                                  <PersonAvatar name={p.name} image={p.image} size={36} />
                                  <span className="min-w-0 flex-1">
                                    <span className="flex items-baseline justify-between gap-2">
                                      <span className="truncate text-[14px] font-semibold">
                                        {idx + 1}. {p.name}
                                      </span>
                                      <span className="shrink-0 text-[11px] text-[#9A9A9E]">
                                        {p.roles.slice(0, 2).join("·")}
                                      </span>
                                    </span>
                                    <span className="mt-0.5 block text-[12px] text-[#6E6E73] tabular-nums">
                                      {personEvidence(p)}
                                    </span>
                                  </span>
                                </button>
                              </li>
                            ))}
                          </ol>
                        )}
                      </div>

                      {/* 가수 */}
                      <div className="border-t border-black pt-3">
                        <h3 className="text-[14px] font-semibold text-black">가수</h3>
                        {top.singers.length === 0 ? (
                          <p className="mt-2 text-[13px] text-[#9A9A9E]">아직 집계된 가수가 없어요</p>
                        ) : (
                          <ol className="mt-2.5 divide-y divide-[#EFEFEF]">
                            {top.singers.map((p, idx) => (
                              <li key={p.id} className="py-2">
                                <button
                                  type="button"
                                  onClick={() => setSelectedPersonId(p.id)}
                                  className="flex w-full items-center gap-2.5 text-left hover:opacity-75"
                                >
                                  <PersonAvatar name={p.name} image={p.image} size={36} />
                                  <span className="min-w-0 flex-1">
                                    <span className="block truncate text-[14px] font-semibold">
                                      {idx + 1}. {p.name}
                                    </span>
                                    <span className="mt-0.5 block text-[12px] text-[#6E6E73] tabular-nums">
                                      {personEvidence(p)}
                                    </span>
                                  </span>
                                </button>
                              </li>
                            ))}
                          </ol>
                        )}
                      </div>

                      {/* 곡 (likes → 재생 시간 → 다시 듣기) */}
                      <div className="border-t border-black pt-3">
                        <h3 className="text-[14px] font-semibold text-black">곡</h3>
                        {top.songs.length === 0 ? (
                          <p className="mt-2 text-[13px] text-[#9A9A9E]">아직 담은 곡이 없어요</p>
                        ) : (
                          <ol className="mt-2.5 divide-y divide-[#EFEFEF]">
                            {top.songs.map((s, idx) => (
                              <li key={s.id} className="py-2">
                                <button
                                  type="button"
                                  onClick={() => startWithSong(s.id)}
                                  className="flex w-full items-center gap-2.5 text-left hover:opacity-75"
                                >
                                  <Cover
                                    releaseGroupId={s.releaseGroupId ?? undefined}
                                    isrc={s.isrc ?? undefined}
                                    fallback={s.cover ?? undefined}
                                    title={s.title}
                                    artist={s.artist}
                                    className="h-9 w-9 shrink-0 rounded-[2px]"
                                  />
                                  <span className="min-w-0 flex-1">
                                    <span className="block truncate text-[14px] font-semibold">
                                      {idx + 1}. {s.title}
                                    </span>
                                    <span className="mt-0.5 block truncate text-[12px] text-[#6E6E73] tabular-nums">
                                      {s.artist} · {songEvidence(s)}
                                    </span>
                                  </span>
                                </button>
                              </li>
                            ))}
                          </ol>
                        )}
                      </div>
                    </div>
                  </section>
                ) : (
                  <section className="rounded-[4px] border border-[#E5E5E5] bg-[#FAFAFB] p-5">
                    <h2 className="text-[17px] font-bold tracking-[-0.02em] text-black">
                      연결 지도 · Top 5 · 결산 카드
                    </h2>
                    <p className="mt-1 text-[13px] leading-relaxed text-[#6E6E73]">
                      Google로 로그인하면 연결 지도와 자주 만난 사람·곡 Top 5, 이미지 결산 카드를 전체 기능으로 볼 수 있어요.
                    </p>
                  </section>
                )}

                {/* 3. 디깅 기록 */}
                <section aria-labelledby="heading-history">
                  <h2 id="heading-history" className="text-[20px] font-bold tracking-[-0.025em]">
                    디깅 기록
                  </h2>
                  <dl className="mt-3 grid grid-cols-2 gap-4 border-y border-[#E5E5E5] py-4 tabular-nums md:grid-cols-4">
                    <div>
                      <dt className="text-[12px] text-[#6E6E73]">탐색한 곡 수</dt>
                      <dd className="mt-1 text-[22px] font-bold tracking-[-0.02em]">
                        {effectiveState.totals.songsSeen}곡
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[12px] text-[#6E6E73]">담은 곡 수</dt>
                      <dd className="mt-1 text-[22px] font-bold tracking-[-0.02em]">
                        {effectiveState.totals.kept}곡
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[12px] text-[#6E6E73]">들은 시간</dt>
                      <dd className="mt-1 text-[22px] font-bold tracking-[-0.02em]">
                        {formatPlayDuration(effectiveState.totals.playMs)}
                      </dd>
                      {(playMeta.sinceLabel || playMeta.legacyNoPlayCount > 0) && (
                        <p className="mt-0.5 text-[11px] leading-snug text-[#9A9A9E]">
                          {playMeta.sinceLabel ?? "프로필 도입 후 기록"}
                          {playMeta.legacyNoPlayCount > 0 && ` · 이전 노트 ${playMeta.legacyNoPlayCount}곡은 재생 기록 없음`}
                        </p>
                      )}
                    </div>
                    <div>
                      <dt className="text-[12px] text-[#6E6E73]">가장 오래 집중한 사람</dt>
                      <dd className="mt-1 truncate text-[17px] font-bold tracking-[-0.02em]">
                        {topFocused ? (
                          <span title={topFocused.name}>
                            {topFocused.name}
                            {topFocused.focusMs >= 1000 && (
                              <span className="ml-1 text-[12px] font-normal text-[#6E6E73]">
                                ({formatPlayDuration(topFocused.focusMs)})
                              </span>
                            )}
                          </span>
                        ) : (
                          <span className="text-[14px] font-normal text-[#9A9A9E]">아직 없음</span>
                        )}
                      </dd>
                    </div>
                  </dl>

                  <div className="mt-4">
                    <h3 className="text-[13px] font-semibold text-[#6E6E73]">가장 긴 디깅 경로</h3>
                    {longestPath.length === 0 ? (
                      <p className="mt-1.5 text-[13px] text-[#9A9A9E]">곡을 담으며 이어 나가면 디깅 경로가 기록됩니다</p>
                    ) : (
                      <ol className="mt-2 flex flex-wrap items-center gap-y-1.5 text-[14px]">
                        {longestPath.map((step, i) => (
                          <li key={`${step.kind}-${step.id}-${i}`} className="inline-flex items-center">
                            {i > 0 && <span className="px-1.5 text-[#B4B4B8]">→</span>}
                            {step.kind === "song" ? (
                              <button
                                type="button"
                                onClick={() => startWithSong(step.id)}
                                className="font-semibold text-black underline decoration-[#D4D4D4] underline-offset-[3px] hover:decoration-black"
                              >
                                {step.label}
                              </button>
                            ) : (
                              <span className="rounded-full border border-[#E5E5E5] px-2.5 py-0.5 text-[13px] text-[#444]">
                                {step.label}
                              </span>
                            )}
                          </li>
                        ))}
                      </ol>
                    )}
                  </div>
                </section>

                {/* 4. 결산 카드 (로그인 시) */}
                {user && (
                  <section aria-labelledby="heading-card">
                    <h2 id="heading-card" className="mb-3 text-[20px] font-bold tracking-[-0.025em]">
                      결산 카드
                    </h2>
                    <SummaryCard
                      userName={user.name}
                      totals={effectiveState.totals}
                      topMakers={top.makers}
                      topSingers={top.singers}
                      topSongs={top.songs}
                      focusedName={topFocused?.name ?? null}
                      sinceLabel={playMeta.sinceLabel}
                    />
                  </section>
                )}

                {/* 5. 개인정보 안내 + 내 데이터 전부 삭제 */}
                {user && (
                  <section aria-labelledby="heading-privacy" className="border-t border-[#E5E5E5] pt-6">
                    <h2 id="heading-privacy" className="text-[15px] font-semibold text-black">
                      개인정보 및 데이터 관리
                    </h2>
                    <p className="mt-1.5 text-[13px] leading-relaxed text-[#6E6E73]">
                      모으는 것: 담기·넘기기·재생 시간·디깅 경로. 다른 사람은 볼 수 없어요
                    </p>

                    {!confirmDelete ? (
                      <button
                        type="button"
                        onClick={() => setConfirmDelete(true)}
                        className="mt-3 min-h-[38px] rounded-full border border-[#D4D4D4] px-4 text-[13px] text-[#6E6E73] hover:border-black hover:text-black"
                      >
                        내 데이터 전부 삭제
                      </button>
                    ) : (
                      <div className="mt-3 flex flex-wrap items-center gap-2 rounded-[4px] border border-black bg-[#FAFAFB] p-3 text-[13px]">
                        <span className="mr-2 font-medium text-black">
                          내 계정에 저장된 모든 곡·인물·디깅 경로 기록을 삭제할까요?
                        </span>
                        <button
                          type="button"
                          disabled={deleting}
                          onClick={async () => {
                            setDeleting(true);
                            try {
                              await deleteAllUserData();
                              setConfirmDelete(false);
                            } finally {
                              setDeleting(false);
                            }
                          }}
                          className="min-h-[34px] rounded-full bg-black px-4 font-semibold text-white disabled:opacity-50"
                        >
                          {deleting ? "삭제 중…" : "전부 삭제"}
                        </button>
                        <button
                          type="button"
                          disabled={deleting}
                          onClick={() => setConfirmDelete(false)}
                          className="min-h-[34px] rounded-full border border-[#D4D4D4] bg-white px-3.5 text-[#6E6E73] hover:text-black"
                        >
                          취소
                        </button>
                      </div>
                    )}
                  </section>
                )}
              </div>
            )}
          </div>
        )}
      </main>

      <PersonDetailSheet
        person={selectedPerson}
        allKeptSongs={noteItems}
        roleFilter={roleFilter}
        signedIn={!!user}
        onClose={() => setSelectedPersonId(null)}
        onStartSong={startWithSong}
        onDigPerson={(p) => void startWithPerson(p)}
      />

      <div className="mx-auto max-w-[760px] px-4">
        <SourceFooter light />
      </div>
    </div>
  );
}
