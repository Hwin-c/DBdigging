"use client";
import { useRouter } from "next/navigation";
import { useMemo } from "react";
import { Cover } from "@/components/swipe/Cover";
import { computeTopLists, type RankedPerson } from "@/lib/profile";
import { buildPersonDigHref } from "@/lib/profile/nav";
import { useProfileSnapshot } from "./AuthMenu";

/**
 * 시작 화면 "내가 많이 듣는" 영역:
 * 로그인 상태이고 프로필 데이터가 있을 때만 내 Top 만든 사람 3명과 Top 곡 3곡을 보여 준다.
 */
export function MyFrequentSection({
  onStartSong,
}: {
  onStartSong: (s: { id: string; title: string; artist: string }) => void;
}) {
  const router = useRouter();
  const { authReady, user, state } = useProfileSnapshot();
  const top = useMemo(() => computeTopLists(state, 3), [state]);

  if (!authReady) return null;

  if (!user) {
    return (
      <section aria-label="내가 많이 듣는" className="relative mt-7 w-full max-w-[520px] px-4 text-center">
        <p className="text-[13px] text-[#9A9A9E]">로그인하면 내가 많이 듣는 곡과 사람이 여기 보여요</p>
      </section>
    );
  }

  if (top.makers.length === 0 && top.songs.length === 0) {
    return null;
  }

  const pickPerson = async (p: RankedPerson) => {
    const href = await buildPersonDigHref(p);
    if (href) router.push(href, { scroll: false });
  };

  return (
    <section aria-label="내가 많이 듣는" className="relative mt-7 w-full max-w-[520px] px-4">
      <h2 className="text-center text-[13px] text-[#6E6E73]">내가 많이 듣는</h2>

      {top.makers.length > 0 && (
        <div className="mt-2.5 flex flex-wrap items-center justify-center gap-2">
          {top.makers.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => void pickPerson(p)}
              title={`${p.name} (${p.roles.join("·")}) 디깅 시작`}
              className="inline-flex min-h-[40px] max-w-[220px] items-center gap-1.5 whitespace-nowrap rounded-full border border-black bg-white px-3.5 text-[13px] font-semibold text-black hover:bg-black hover:text-white"
            >
              <span className="truncate">{p.name}</span>
              <span className="shrink-0 text-[11px] font-normal opacity-65">{p.roles[0]}</span>
            </button>
          ))}
        </div>
      )}

      {top.songs.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
          {top.songs.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => onStartSong({ id: s.id, title: s.title, artist: s.artist })}
              title={`${s.title} · ${s.artist}`}
              className="flex min-h-[40px] max-w-[230px] items-center gap-2 rounded-full border border-[#E5E5E5] bg-white py-1 pl-1.5 pr-3.5 text-[13px] text-black hover:border-black"
            >
              <Cover
                releaseGroupId={s.releaseGroupId ?? undefined}
                isrc={s.isrc ?? undefined}
                fallback={s.cover ?? undefined}
                preferDeezer
                quiet
                title={s.title}
                artist={s.artist}
                className="h-7 w-7 shrink-0 rounded-full"
              />
              <span className="truncate">{s.title}</span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
