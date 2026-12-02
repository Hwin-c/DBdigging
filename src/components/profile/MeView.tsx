"use client";
import { Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { SourceFooter } from "@/components/dig/SourceFooter";
import {
  buildCreditGraph,
  computeTopLists,
  deleteAllUserData,
  formatPlayDuration,
  longestSessionPath,
  mostFocusedPerson,
  signInWithGoogle,
  type GraphPersonNode,
  type RankedPerson,
} from "@/lib/profile";
import { buildPersonDigHref } from "@/lib/profile/nav";
import { AuthMenu, useProfileSnapshot } from "./AuthMenu";
import { CreditMap } from "./CreditMap";
import { SummaryCard } from "./SummaryCard";

function personEvidence(p: { keptSongs: number; playMs: number }): string {
  const parts: string[] = [];
  if (p.keptSongs > 0) parts.push(`담은 곡 ${p.keptSongs}곡`);
  if (p.playMs >= 1000) parts.push(formatPlayDuration(p.playMs));
  return parts.join(" · ") || "탐색 기록";
}

function songEvidence(s: { kept: boolean; playMs: number; replays: number }): string {
  const parts: string[] = [];
  if (s.playMs >= 1000) parts.push(formatPlayDuration(s.playMs));
  if (s.replays > 0) parts.push(`다시 들음 ${s.replays}회`);
  if (s.kept) parts.push("담은 곡");
  return parts.join(" · ") || "탐색함";
}

export function MeView() {
  const router = useRouter();
  const { authReady, loadingRemote, user, state } = useProfileSnapshot();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const graph = useMemo(() => buildCreditGraph(state, 30), [state]);
  const top = useMemo(() => computeTopLists(state, 5), [state]);
  const longestPath = useMemo(() => longestSessionPath(state), [state]);
  const topFocused = useMemo(() => mostFocusedPerson(state), [state]);

  const startWithPerson = async (p: RankedPerson | GraphPersonNode) => {
    const href = await buildPersonDigHref(p);
    if (href) router.push(href);
    else router.push("/");
  };

  const startWithSong = (songId: string) => {
    router.push(`/?dig=${encodeURIComponent(songId)}`);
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

        {authReady && !loadingRemote && !user && (
          <section className="mx-auto flex min-h-[56svh] max-w-[420px] flex-col items-center justify-center text-center">
            <h1 className="text-[28px] font-bold tracking-[-0.03em]">내 음악 프로필</h1>
            <p className="mt-2 text-[14px] leading-relaxed text-[#6E6E73]">
              Google 계정으로 로그인하면 내가 담은 곡을 만든 사람 지도와 자주 들은 기록을 모아 볼 수 있어요.
            </p>
            <button
              type="button"
              onClick={() => void signInWithGoogle()}
              className="mt-6 min-h-[44px] rounded-full bg-black px-6 text-[15px] font-semibold text-white"
            >
              Google로 로그인
            </button>
          </section>
        )}

        {authReady && !loadingRemote && user && (
          <div className="space-y-12">
            {/* 머리글 */}
            <section className="border-b border-[#E5E5E5] pb-5">
              <h1 className="text-[30px] font-bold tracking-[-0.035em] md:text-[36px]">
                {user.name ? `${user.name}의 음악 프로필` : "내 음악 프로필"}
              </h1>
              <p className="mt-1 text-[14px] text-[#6E6E73]">
                담은 곡의 크레딧과 재생 기록으로 모은 나만의 디깅 라이너 노트
              </p>
            </section>

            {/* 1. 내 음악을 만든 사람 지도 */}
            <section aria-labelledby="heading-map">
              <div className="mb-3 flex items-baseline justify-between gap-2">
                <h2 id="heading-map" className="text-[20px] font-bold tracking-[-0.025em]">
                  내 음악을 만든 사람 지도
                </h2>
                <span className="text-[12px] text-[#9A9A9E]">상위 30명 · 원 크기 = 담은 곡 수</span>
              </div>
              <CreditMap
                nodes={graph.nodes}
                edges={graph.edges}
                keptSongCount={graph.keptSongCount}
                onPickPerson={(p) => void startWithPerson(p)}
                onPickSong={startWithSong}
                onGoDig={() => router.push("/")}
              />
            </section>

            {/* 2. My Top 5 */}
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
                            onClick={() => void startWithPerson(p)}
                            className="block w-full text-left hover:opacity-75"
                          >
                            <span className="flex items-baseline justify-between gap-2">
                              <span className="truncate text-[14px] font-semibold">
                                {idx + 1}. {p.name}
                              </span>
                              <span className="shrink-0 text-[11px] text-[#9A9A9E]">{p.roles.slice(0, 2).join("·")}</span>
                            </span>
                            <span className="mt-0.5 block text-[12px] text-[#6E6E73] tabular-nums">
                              {personEvidence(p)}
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
                            onClick={() => void startWithPerson(p)}
                            className="block w-full text-left hover:opacity-75"
                          >
                            <span className="block truncate text-[14px] font-semibold">
                              {idx + 1}. {p.name}
                            </span>
                            <span className="mt-0.5 block text-[12px] text-[#6E6E73] tabular-nums">
                              {personEvidence(p)}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ol>
                  )}
                </div>

                {/* 곡 */}
                <div className="border-t border-black pt-3">
                  <h3 className="text-[14px] font-semibold text-black">곡</h3>
                  {top.songs.length === 0 ? (
                    <p className="mt-2 text-[13px] text-[#9A9A9E]">아직 재생하거나 담은 곡이 없어요</p>
                  ) : (
                    <ol className="mt-2.5 divide-y divide-[#EFEFEF]">
                      {top.songs.map((s, idx) => (
                        <li key={s.id} className="py-2">
                          <button
                            type="button"
                            onClick={() => startWithSong(s.id)}
                            className="block w-full text-left hover:opacity-75"
                          >
                            <span className="block truncate text-[14px] font-semibold">
                              {idx + 1}. {s.title}
                            </span>
                            <span className="mt-0.5 block truncate text-[12px] text-[#6E6E73] tabular-nums">
                              {s.artist} · {songEvidence(s)}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
              </div>
            </section>

            {/* 3. 디깅 기록 */}
            <section aria-labelledby="heading-history">
              <h2 id="heading-history" className="text-[20px] font-bold tracking-[-0.025em]">
                디깅 기록
              </h2>
              <dl className="mt-3 grid grid-cols-2 gap-4 border-y border-[#E5E5E5] py-4 tabular-nums md:grid-cols-4">
                <div>
                  <dt className="text-[12px] text-[#6E6E73]">탐색한 곡 수</dt>
                  <dd className="mt-1 text-[22px] font-bold tracking-[-0.02em]">{state.totals.songsSeen}곡</dd>
                </div>
                <div>
                  <dt className="text-[12px] text-[#6E6E73]">담은 곡 수</dt>
                  <dd className="mt-1 text-[22px] font-bold tracking-[-0.02em]">{state.totals.kept}곡</dd>
                </div>
                <div>
                  <dt className="text-[12px] text-[#6E6E73]">들은 시간</dt>
                  <dd className="mt-1 text-[22px] font-bold tracking-[-0.02em]">
                    {formatPlayDuration(state.totals.playMs)}
                  </dd>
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

            {/* 4. 결산 카드 */}
            <section aria-labelledby="heading-card">
              <h2 id="heading-card" className="mb-3 text-[20px] font-bold tracking-[-0.025em]">
                결산 카드
              </h2>
              <SummaryCard
                userName={user.name}
                totals={state.totals}
                topMakers={top.makers}
                topSingers={top.singers}
                topSongs={top.songs}
                focusedName={topFocused?.name ?? null}
              />
            </section>

            {/* 5. 개인정보 안내 + 내 데이터 전부 삭제 */}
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
          </div>
        )}
      </main>

      <div className="mx-auto max-w-[760px] px-4">
        <SourceFooter light />
      </div>
    </div>
  );
}
