"use client";
import clsx from "clsx";
import {
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from "d3-force";
import { useEffect, useId, useMemo, useState } from "react";
import { Cover } from "@/components/swipe/Cover";
import { findCover } from "@/lib/preview";
import {
  buildCreditGraph,
  type GraphNode,
  type GraphPersonNode,
  type GraphSongNode,
  type PersonRoleFilter,
  type ProfileState,
} from "@/lib/profile";
import { PersonAvatar } from "./PersonAvatar";

type SimNode = GraphNode &
  SimulationNodeDatum & {
    r: number;
  };

type SimLink = SimulationLinkDatum<SimNode> & {
  sourceId: string;
  targetId: string;
  role: string;
};

const WIDTH = 680;
const HEIGHT = 440;
const PAD = 38;
const SONG_HALF = 13;

function personRadius(keptSongs: number, maxKept: number): number {
  if (maxKept <= 1) return 17;
  const ratio = Math.min(1, (keptSongs - 1) / Math.max(1, maxKept - 1));
  return Math.round(16 + ratio * 14);
}

function firstChar(name: string): string {
  const t = name.trim();
  if (!t) return "?";
  const [ch] = Array.from(t);
  return (ch ?? "?").toUpperCase();
}

export function CreditMap({
  state,
  roleFilter = "all",
  onPickPerson,
  onOpenPersonPanel,
  onPickSong,
  onGoDig,
}: {
  state: ProfileState;
  roleFilter?: PersonRoleFilter;
  onPickPerson: (p: GraphPersonNode) => void;
  onOpenPersonPanel?: (p: GraphPersonNode) => void;
  onPickSong: (songId: string) => void;
  onGoDig: () => void;
}) {
  const uidPrefix = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const [showAll, setShowAll] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [brokenImgs, setBrokenImgs] = useState<Record<string, boolean>>({});
  const [resolvedCovers, setResolvedCovers] = useState<Record<string, string>>({});

  const graph = useMemo(
    () => buildCreditGraph(state, 30, showAll ? 1 : 2, roleFilter),
    [state, showAll, roleFilter],
  );

  // 저장된 cover가 없는 곡 노드는 releaseGroupId 또는 Deezer ISRC 커버를 보충 조회
  useEffect(() => {
    let live = true;
    const missing = graph.nodes.filter(
      (n): n is GraphSongNode => n.kind === "song" && !n.cover && !resolvedCovers[n.id] && !!n.isrc,
    );
    for (const s of missing) {
      void findCover(s.isrc!, { title: s.title }).then((url) => {
        if (!live || !url) return;
        setResolvedCovers((prev) => (prev[s.id] ? prev : { ...prev, [s.id]: url }));
      });
    }
    return () => {
      live = false;
    };
  }, [graph.nodes, resolvedCovers]);

  const layout = useMemo(() => {
    if (graph.keptSongCount < 3 || graph.nodes.length === 0) return null;
    const maxKept = Math.max(
      1,
      ...graph.nodes.filter((n): n is GraphPersonNode => n.kind === "person").map((n) => n.keptSongs),
    );

    const simNodes: SimNode[] = graph.nodes.map((n, i) => {
      const angle = (i / graph.nodes.length) * Math.PI * 2;
      const dist = n.kind === "person" ? 95 : 150;
      return {
        ...n,
        r: n.kind === "person" ? personRadius(n.keptSongs, maxKept) : SONG_HALF + 2,
        x: WIDTH / 2 + Math.cos(angle) * dist,
        y: HEIGHT / 2 + Math.sin(angle) * dist,
      };
    });

    const simLinks: SimLink[] = graph.edges.map((e) => ({
      source: e.source,
      target: e.target,
      sourceId: e.source,
      targetId: e.target,
      role: e.role,
    }));

    const sim = forceSimulation<SimNode>(simNodes)
      .force(
        "link",
        forceLink<SimNode, SimLink>(simLinks)
          .id((d) => d.id)
          .distance(68)
          .strength(0.65),
      )
      .force(
        "charge",
        forceManyBody<SimNode>()
          .strength((d) => (d.kind === "person" ? -210 : -125))
          .distanceMax(290),
      )
      .force("center", forceCenter<SimNode>(WIDTH / 2, HEIGHT / 2))
      .force("x", forceX<SimNode>(WIDTH / 2).strength(0.08))
      .force("y", forceY<SimNode>(HEIGHT / 2).strength(0.1))
      .force("collide", forceCollide<SimNode>((d) => d.r + 14).iterations(2));

    sim.tick(200);
    sim.stop();

    for (const n of simNodes) {
      n.x = Math.max(PAD + n.r, Math.min(WIDTH - PAD - n.r, n.x ?? WIDTH / 2));
      n.y = Math.max(PAD + n.r, Math.min(HEIGHT - PAD - n.r - 12, n.y ?? HEIGHT / 2));
    }

    const byId = new Map(simNodes.map((n) => [n.id, n]));
    return { simNodes, simLinks, byId };
  }, [graph.nodes, graph.edges, graph.keptSongCount]);

  if (graph.keptSongCount < 3) {
    return (
      <div className="flex min-h-[240px] flex-col items-center justify-center rounded-[4px] border border-[#E5E5E5] bg-[#FAFAFB] px-6 py-10 text-center">
        <p className="text-[17px] font-semibold tracking-[-0.02em] text-black">곡을 더 담으면 지도가 생겨요</p>
        <p className="mt-1.5 text-[13px] text-[#6E6E73]">
          지금 담은 곡 {graph.keptSongCount}곡 · 3곡 이상 담으면 만든 사람과 곡의 연결이 그려집니다
        </p>
        <button
          type="button"
          onClick={onGoDig}
          className="mt-4 min-h-[40px] rounded-full bg-black px-5 text-[13px] font-semibold text-white"
        >
          곡 디깅하러 가기
        </button>
      </div>
    );
  }

  if (!layout) {
    return (
      <div className="flex min-h-[220px] flex-col items-center justify-center rounded-[4px] border border-[#E5E5E5] bg-[#FAFAFB] px-6 py-10 text-center">
        <p className="text-[16px] font-semibold tracking-[-0.02em] text-black">
          담은 곡 2곡 이상에 겹쳐 참여한 사람이 아직 없어요
        </p>
        <p className="mt-1 text-[13px] text-[#6E6E73]">
          모두 보기를 누르면 1곡씩 참여한 사람까지 연결 지도로 볼 수 있어요
        </p>
        {graph.totalQualifiedAll > 0 && (
          <button
            type="button"
            onClick={() => setShowAll(true)}
            className="mt-4 min-h-[38px] rounded-full border border-black bg-white px-4 text-[13px] font-semibold text-black hover:bg-black hover:text-white"
          >
            모두 보기
          </button>
        )}
      </div>
    );
  }

  const activeNode = selectedId ? layout.byId.get(selectedId) : undefined;
  const activeKey = activeNode ? activeNode.id : null;

  const connectedIds = new Set<string>();
  if (activeKey) {
    connectedIds.add(activeKey);
    for (const l of layout.simLinks) {
      if (l.sourceId === activeKey) connectedIds.add(l.targetId);
      if (l.targetId === activeKey) connectedIds.add(l.sourceId);
    }
  }

  const connectedMakersForSong =
    activeNode?.kind === "song"
      ? layout.simLinks
          .filter((l) => l.targetId === activeNode.id)
          .map((l) => layout.byId.get(l.sourceId))
          .filter((p): p is SimNode & GraphPersonNode => !!p && p.kind === "person")
      : [];

  return (
    <div>
      {/* 필터 바: 기본은 keptSongs 2 이상 + 모두 보기 전환 */}
      <div className="mb-2 flex items-center justify-between gap-2 text-[12px] text-[#6E6E73]">
        <span>{showAll ? "상위 30명 모두 표시 중" : "담은 곡 2곡 이상 참여한 사람만 표시 중"}</span>
        <button
          type="button"
          onClick={() => {
            setShowAll((v) => !v);
            setSelectedId(null);
          }}
          className="min-h-[32px] rounded-full border border-[#D4D4D4] bg-white px-3 text-[12px] font-medium text-black hover:border-black"
        >
          {showAll ? "2곡 이상만 보기" : "모두 보기"}
        </button>
      </div>

      <div className="grid gap-3 lg:grid-cols-[1fr_240px]">
        <div className="overflow-hidden rounded-[4px] border border-[#E5E5E5] bg-[#FAFAFB]">
          <svg
            viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
            role="img"
            aria-label="내 음악을 만든 사람과 담은 곡 연결 지도"
            onClick={() => setSelectedId(null)}
            className="block h-auto w-full select-none"
          >
            <defs>
              {layout.simNodes.map((n, idx) => {
                const clipId = `${uidPrefix}-clip-${idx}`;
                return n.kind === "person" ? (
                  <clipPath key={clipId} id={clipId}>
                    <circle r={n.r} cx={0} cy={0} />
                  </clipPath>
                ) : (
                  <clipPath key={clipId} id={clipId}>
                    <rect x={-SONG_HALF} y={-SONG_HALF} width={SONG_HALF * 2} height={SONG_HALF * 2} rx={3} />
                  </clipPath>
                );
              })}
            </defs>

            {/* 크레딧 선 */}
            <g>
              {layout.simLinks.map((l, idx) => {
                const s = layout.byId.get(l.sourceId);
                const t = layout.byId.get(l.targetId);
                if (!s || !t) return null;
                const hi = activeKey && (l.sourceId === activeKey || l.targetId === activeKey);
                const dim = activeKey && !hi;
                return (
                  <line
                    key={`${l.sourceId}-${l.targetId}-${idx}`}
                    x1={s.x}
                    y1={s.y}
                    x2={t.x}
                    y2={t.y}
                    stroke={hi ? "#000000" : "#C8C8CC"}
                    strokeWidth={hi ? 1.8 : 1.1}
                    opacity={dim ? 0.14 : 0.88}
                  />
                );
              })}
            </g>

            {/* 곡 노드: 표지 사각형 + 제목 툴팁 */}
            <g>
              {layout.simNodes.map((n, idx) => {
                if (n.kind !== "song") return null;
                const isSelected = activeKey === n.id;
                const dim = activeKey && !connectedIds.has(n.id);
                const clipId = `${uidPrefix}-clip-${idx}`;
                const caa = n.releaseGroupId
                  ? `https://coverartarchive.org/release-group/${n.releaseGroupId}/front-250`
                  : null;
                const coverHref = !brokenImgs[n.id] ? (n.cover ?? resolvedCovers[n.id] ?? caa) : null;

                return (
                  <g
                    key={n.id}
                    transform={`translate(${n.x},${n.y})`}
                    opacity={dim ? 0.16 : 1}
                    className="cursor-pointer"
                    role="button"
                    tabIndex={0}
                    aria-label={`담은 곡 ${n.title} (${n.artist})`}
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedId((prev) => (prev === n.id ? null : n.id));
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        e.stopPropagation();
                        setSelectedId((prev) => (prev === n.id ? null : n.id));
                      }
                    }}
                  >
                    <title>{`${n.title} — ${n.artist}`}</title>
                    {coverHref ? (
                      <>
                        <rect
                          x={-SONG_HALF}
                          y={-SONG_HALF}
                          width={SONG_HALF * 2}
                          height={SONG_HALF * 2}
                          rx={3}
                          fill="#EDEDED"
                        />
                        <image
                          href={coverHref}
                          x={-SONG_HALF}
                          y={-SONG_HALF}
                          width={SONG_HALF * 2}
                          height={SONG_HALF * 2}
                          preserveAspectRatio="xMidYMid slice"
                          clipPath={`url(#${clipId})`}
                          onError={() => setBrokenImgs((prev) => ({ ...prev, [n.id]: true }))}
                        />
                        <rect
                          x={-SONG_HALF}
                          y={-SONG_HALF}
                          width={SONG_HALF * 2}
                          height={SONG_HALF * 2}
                          rx={3}
                          fill="none"
                          stroke={isSelected ? "#000000" : "#FFFFFF"}
                          strokeWidth={isSelected ? 2.2 : 1.2}
                        />
                      </>
                    ) : (
                      <>
                        <rect
                          x={-SONG_HALF}
                          y={-SONG_HALF}
                          width={SONG_HALF * 2}
                          height={SONG_HALF * 2}
                          rx={3}
                          fill="#111111"
                          stroke={isSelected ? "#000000" : "#FFFFFF"}
                          strokeWidth={isSelected ? 2.2 : 1.2}
                        />
                        <circle r={2.6} fill="#FFFFFF" />
                      </>
                    )}
                  </g>
                );
              })}
            </g>

            {/* 사람 노드: 사진 원(크기 = keptSongs), 없으면 이름 첫 글자 원(흑백) */}
            <g>
              {layout.simNodes.map((n, idx) => {
                if (n.kind !== "person") return null;
                const isSelected = activeKey === n.id;
                const dim = activeKey && !connectedIds.has(n.id);
                const clipId = `${uidPrefix}-clip-${idx}`;
                const photoHref = !brokenImgs[n.id] && n.image ? n.image : null;

                return (
                  <g
                    key={n.id}
                    transform={`translate(${n.x},${n.y})`}
                    opacity={dim ? 0.16 : 1}
                    className="cursor-pointer"
                    role="button"
                    tabIndex={0}
                    aria-label={`${n.name}: 담은 곡 ${n.keptSongs}곡`}
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedId(n.id);
                      onOpenPersonPanel?.(n);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        e.stopPropagation();
                        setSelectedId(n.id);
                        onOpenPersonPanel?.(n);
                      }
                    }}
                  >
                    <title>{`${n.name}: 담은 곡 ${n.keptSongs}곡(${n.songTitles.join(", ")})`}</title>
                    <circle r={n.r} fill="#F2F2F4" />
                    {photoHref ? (
                      <image
                        href={photoHref}
                        x={-n.r}
                        y={-n.r}
                        width={n.r * 2}
                        height={n.r * 2}
                        preserveAspectRatio="xMidYMid slice"
                        clipPath={`url(#${clipId})`}
                        onError={() => setBrokenImgs((prev) => ({ ...prev, [n.id]: true }))}
                      />
                    ) : (
                      <text
                        dy="0.35em"
                        textAnchor="middle"
                        style={{ fontSize: Math.max(10, Math.round(n.r * 0.72)) }}
                        className="fill-black font-bold"
                      >
                        {firstChar(n.name)}
                      </text>
                    )}
                    <circle
                      r={n.r}
                      fill="none"
                      stroke="#000000"
                      strokeWidth={isSelected ? 2.6 : 1.4}
                    />
                    <text
                      y={n.r + 13}
                      textAnchor="middle"
                      className={clsx("text-[10.5px]", isSelected ? "fill-black font-bold" : "fill-[#222222] font-medium")}
                    >
                      {n.name.length > 12 ? `${n.name.slice(0, 12)}…` : n.name}
                    </text>
                  </g>
                );
              })}
            </g>
          </svg>
        </div>

        {/* 오른쪽(모바일은 아래) 선택 상세 패널 */}
        <aside className="flex flex-col justify-between rounded-[4px] border border-[#E5E5E5] bg-white p-4">
          {activeNode ? (
            activeNode.kind === "person" ? (
              <div>
                <div className="flex items-center gap-2.5">
                  <PersonAvatar name={activeNode.name} image={activeNode.image} size={40} />
                  <div className="min-w-0">
                    <p className="truncate text-[15px] font-bold text-black">{activeNode.name}</p>
                    <p className="truncate text-[12px] text-[#6E6E73]">{activeNode.roles.join(" · ")}</p>
                  </div>
                </div>
                <p className="mt-3 text-[13px] leading-relaxed text-black">
                  <span className="font-semibold">
                    {activeNode.name}: 담은 곡 {activeNode.keptSongs}곡
                  </span>
                  ({activeNode.songTitles.join(", ")})
                </p>
                <div className="mt-4 flex flex-col gap-1.5">
                  {onOpenPersonPanel && (
                    <button
                      type="button"
                      onClick={() => onOpenPersonPanel(activeNode)}
                      className="min-h-[36px] w-full rounded-full border border-black bg-white px-4 text-[13px] font-semibold text-black hover:bg-black hover:text-white"
                    >
                      곡 목록 · 프로필 열기
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onPickPerson(activeNode)}
                    className="min-h-[38px] w-full rounded-full bg-black px-4 text-[13px] font-semibold text-white"
                  >
                    이 사람으로 디깅
                  </button>
                </div>
              </div>
            ) : (
              <div>
                <div className="flex items-center gap-2.5">
                  <Cover
                    releaseGroupId={activeNode.releaseGroupId ?? undefined}
                    isrc={activeNode.isrc ?? undefined}
                    fallback={activeNode.cover ?? undefined}
                    title={activeNode.title}
                    artist={activeNode.artist}
                    className="h-11 w-11 shrink-0 rounded-[2px]"
                  />
                  <div className="min-w-0">
                    <p className="truncate text-[15px] font-bold text-black">{activeNode.title}</p>
                    <p className="truncate text-[12px] text-[#6E6E73]">{activeNode.artist}</p>
                  </div>
                </div>
                {connectedMakersForSong.length > 0 && (
                  <p className="mt-3 text-[13px] leading-relaxed text-[#444]">
                    만든 사람: {connectedMakersForSong.map((m) => m.name).join(", ")}
                  </p>
                )}
                <button
                  type="button"
                  onClick={() => onPickSong(activeNode.rawId)}
                  className="mt-4 min-h-[38px] w-full rounded-full bg-black px-4 text-[13px] font-semibold text-white"
                >
                  이 곡으로 디깅
                </button>
              </div>
            )
          ) : (
            <div className="text-[13px] leading-relaxed text-[#6E6E73]">
              <p className="font-semibold text-black">노드를 눌러 연결을 확인해 보세요</p>
              <p className="mt-1">
                사람 원이나 곡 표지를 누르면 연결된 크레딧만 진하게 보이고, 참여한 담은 곡 목록이 여기에 표시돼요.
              </p>
            </div>
          )}

          {activeNode && (
            <button
              type="button"
              onClick={() => setSelectedId(null)}
              className="mt-3 text-left text-[12px] text-[#6E6E73] underline underline-offset-2 hover:text-black"
            >
              선택 해제
            </button>
          )}
        </aside>
      </div>

      {/* 범례 두 줄 */}
      <div aria-label="연결 지도 범례" className="mt-2.5 space-y-0.5 text-[12px] leading-relaxed text-[#6E6E73]">
        <p>원 크기 = 내가 담은 곡 중 이 사람이 만든 곡 수</p>
        <p>선 = 이 사람이 이 곡을 만들었어요</p>
      </div>
    </div>
  );
}
