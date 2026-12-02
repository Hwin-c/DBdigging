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
import { useMemo, useState } from "react";
import type { GraphEdge, GraphNode, GraphPersonNode } from "@/lib/profile";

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

function personRadius(keptSongs: number, maxKept: number): number {
  if (maxKept <= 1) return 16;
  const ratio = Math.min(1, (keptSongs - 1) / Math.max(1, maxKept - 1));
  return Math.round(14 + ratio * 15);
}

/**
 * 역할별 흑백 모양·테두리 구분 (색 구분 금지):
 * - 작곡: 이중 실선 원
 * - 작사: 파선 원
 * - 편곡: 마름모(다이아몬드)
 * - 프로듀서: 굵은 테두리 모서리 둥근 사각형
 * - 가수: 점선 원
 */
function PersonShape({ role, r, active }: { role: GraphPersonNode["primaryRole"]; r: number; active: boolean }) {
  const fill = active ? "#000000" : role === "프로듀서" ? "#F2F2F4" : "#FFFFFF";
  const stroke = "#000000";

  if (role === "편곡") {
    const d = r * 1.18;
    const pts = `0,${-d} ${d},0 0,${d} ${-d},0`;
    return <polygon points={pts} fill={fill} stroke={stroke} strokeWidth={1.6} />;
  }

  if (role === "프로듀서") {
    const side = r * 1.72;
    return (
      <rect
        x={-side / 2}
        y={-side / 2}
        width={side}
        height={side}
        rx={5}
        fill={fill}
        stroke={stroke}
        strokeWidth={2.4}
      />
    );
  }

  if (role === "작곡") {
    return (
      <>
        <circle r={r} fill={fill} stroke={stroke} strokeWidth={1.7} />
        <circle r={Math.max(4, r - 4)} fill="none" stroke={active ? "#FFFFFF" : stroke} strokeWidth={1} />
      </>
    );
  }

  if (role === "작사") {
    return <circle r={r} fill={fill} stroke={stroke} strokeWidth={1.7} strokeDasharray="4.5 2.5" />;
  }

  // 가수
  return <circle r={r} fill={fill} stroke={stroke} strokeWidth={1.7} strokeDasharray="1.6 2.6" />;
}

export function CreditMap({
  nodes,
  edges,
  keptSongCount,
  onPickPerson,
  onPickSong,
  onGoDig,
}: {
  nodes: GraphNode[];
  edges: GraphEdge[];
  keptSongCount: number;
  onPickPerson: (p: GraphPersonNode) => void;
  onPickSong: (songId: string) => void;
  onGoDig: () => void;
}) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const layout = useMemo(() => {
    if (keptSongCount < 3 || nodes.length === 0) return null;
    const maxKept = Math.max(
      1,
      ...nodes.filter((n): n is GraphPersonNode => n.kind === "person").map((n) => n.keptSongs),
    );

    // 결정론적 초기 배치 (재렌더 시 흔들림 방지)
    const simNodes: SimNode[] = nodes.map((n, i) => {
      const angle = (i / nodes.length) * Math.PI * 2;
      const dist = n.kind === "person" ? 95 : 145;
      return {
        ...n,
        r: n.kind === "person" ? personRadius(n.keptSongs, maxKept) : 11,
        x: WIDTH / 2 + Math.cos(angle) * dist,
        y: HEIGHT / 2 + Math.sin(angle) * dist,
      };
    });

    const simLinks: SimLink[] = edges.map((e) => ({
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
          .distance(62)
          .strength(0.65),
      )
      .force("charge", forceManyBody<SimNode>().strength((d) => (d.kind === "person" ? -190 : -110)).distanceMax(280))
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
  }, [nodes, edges, keptSongCount]);

  if (keptSongCount < 3 || !layout) {
    return (
      <div className="flex min-h-[240px] flex-col items-center justify-center rounded-[4px] border border-[#E5E5E5] bg-[#FAFAFB] px-6 py-10 text-center">
        <p className="text-[17px] font-semibold tracking-[-0.02em] text-black">곡을 더 담으면 지도가 생겨요</p>
        <p className="mt-1.5 text-[13px] text-[#6E6E73]">
          지금 담은 곡 {keptSongCount}곡 · 3곡 이상 담으면 만든 사람과 곡의 연결이 그려집니다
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

  const connectedToHover = new Set<string>();
  if (hoveredId) {
    connectedToHover.add(hoveredId);
    for (const l of layout.simLinks) {
      if (l.sourceId === hoveredId) connectedToHover.add(l.targetId);
      if (l.targetId === hoveredId) connectedToHover.add(l.sourceId);
    }
  }

  const hoveredNode = hoveredId ? layout.byId.get(hoveredId) : undefined;

  return (
    <div>
      <div className="overflow-hidden rounded-[4px] border border-[#E5E5E5] bg-[#FAFAFB]">
        <svg
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          role="img"
          aria-label="내 음악을 만든 사람과 담은 곡 연결 지도"
          className="block h-auto w-full select-none"
        >
          {/* 크레딧 간선 */}
          <g>
            {layout.simLinks.map((l, idx) => {
              const s = layout.byId.get(l.sourceId);
              const t = layout.byId.get(l.targetId);
              if (!s || !t) return null;
              const hi = hoveredId && (l.sourceId === hoveredId || l.targetId === hoveredId);
              const dim = hoveredId && !hi;
              return (
                <line
                  key={`${l.sourceId}-${l.targetId}-${idx}`}
                  x1={s.x}
                  y1={s.y}
                  x2={t.x}
                  y2={t.y}
                  stroke={hi ? "#000000" : "#C8C8CC"}
                  strokeWidth={hi ? 1.6 : 1}
                  opacity={dim ? 0.2 : 0.85}
                />
              );
            })}
          </g>

          {/* 담은 곡 노드 (작은 LP 슬리브 정사각형) */}
          <g>
            {layout.simNodes
              .filter((n): n is SimNode & { kind: "song" } => n.kind === "song")
              .map((n) => {
                const active = hoveredId === n.id;
                const dim = hoveredId && !connectedToHover.has(n.id);
                const rawSongId = n.id.slice(2);
                return (
                  <g
                    key={n.id}
                    transform={`translate(${n.x},${n.y})`}
                    opacity={dim ? 0.25 : 1}
                    className="cursor-pointer"
                    role="button"
                    tabIndex={0}
                    aria-label={`담은 곡 ${n.title} (${n.artist}) 디깅 시작`}
                    onMouseEnter={() => setHoveredId(n.id)}
                    onMouseLeave={() => setHoveredId(null)}
                    onFocus={() => setHoveredId(n.id)}
                    onBlur={() => setHoveredId(null)}
                    onClick={() => onPickSong(rawSongId)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onPickSong(rawSongId);
                      }
                    }}
                  >
                    <title>{`${n.title} — ${n.artist}`}</title>
                    <rect
                      x={-9}
                      y={-9}
                      width={18}
                      height={18}
                      rx={2}
                      fill="#111111"
                      stroke="#FFFFFF"
                      strokeWidth={active ? 2 : 1}
                    />
                    <circle r={2.4} fill="#FFFFFF" />
                    {active && (
                      <text
                        y={21}
                        textAnchor="middle"
                        className="fill-black text-[10px] font-medium"
                      >
                        {n.title.length > 14 ? `${n.title.slice(0, 14)}…` : n.title}
                      </text>
                    )}
                  </g>
                );
              })}
          </g>

          {/* 사람 노드 (모양·테두리로 역할 구분, 크기 = keptSongs) */}
          <g>
            {layout.simNodes
              .filter((n): n is SimNode & GraphPersonNode => n.kind === "person")
              .map((n) => {
                const active = hoveredId === n.id;
                const dim = hoveredId && !connectedToHover.has(n.id);
                return (
                  <g
                    key={n.id}
                    transform={`translate(${n.x},${n.y})`}
                    opacity={dim ? 0.25 : 1}
                    className="cursor-pointer"
                    role="button"
                    tabIndex={0}
                    aria-label={`${n.name} (${n.roles.join("·")}, 담은 곡 ${n.keptSongs}곡) 디깅 시작`}
                    onMouseEnter={() => setHoveredId(n.id)}
                    onMouseLeave={() => setHoveredId(null)}
                    onFocus={() => setHoveredId(n.id)}
                    onBlur={() => setHoveredId(null)}
                    onClick={() => onPickPerson(n)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onPickPerson(n);
                      }
                    }}
                  >
                    <title>{`${n.name} (${n.roles.join("·")}) · 담은 곡 ${n.keptSongs}곡`}</title>
                    <PersonShape role={n.primaryRole} r={n.r} active={active} />
                    <text
                      y={n.r + 12}
                      textAnchor="middle"
                      className={clsx("text-[10.5px]", active ? "fill-black font-bold" : "fill-[#222222] font-medium")}
                    >
                      {n.name.length > 12 ? `${n.name.slice(0, 12)}…` : n.name}
                    </text>
                  </g>
                );
              })}
          </g>
        </svg>

        {/* 선택·가리킨 노드 상세 줄 */}
        <div className="flex min-h-[36px] items-center justify-between border-t border-[#EAEAEA] bg-white px-3.5 py-2 text-[12px] text-[#6E6E73]">
          {hoveredNode ? (
            hoveredNode.kind === "person" ? (
              <span>
                <strong className="font-semibold text-black">{hoveredNode.name}</strong> · {hoveredNode.roles.join("·")} · 담은 곡{" "}
                {hoveredNode.keptSongs}곡 (누르면 이 사람으로 디깅)
              </span>
            ) : (
              <span>
                <strong className="font-semibold text-black">{hoveredNode.title}</strong> · {hoveredNode.artist} (누르면 이 곡으로 디깅)
              </span>
            )
          ) : (
            <span>사람이나 곡 노드를 누르면 거기서부터 바로 디깅을 이어 갑니다</span>
          )}
        </div>
      </div>

      {/* 범례: 모양·테두리로만 구분 */}
      <ul aria-label="노드 모양 범례" className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[12px] text-[#6E6E73]">
        <li className="inline-flex items-center gap-1.5">
          <svg width="14" height="14" viewBox="-8 -8 16 16" aria-hidden>
            <circle r="6.2" fill="#FFF" stroke="#000" strokeWidth="1.4" />
            <circle r="3.4" fill="none" stroke="#000" strokeWidth="0.9" />
          </svg>
          작곡
        </li>
        <li className="inline-flex items-center gap-1.5">
          <svg width="14" height="14" viewBox="-8 -8 16 16" aria-hidden>
            <circle r="6.2" fill="#FFF" stroke="#000" strokeWidth="1.4" strokeDasharray="3.2 2" />
          </svg>
          작사
        </li>
        <li className="inline-flex items-center gap-1.5">
          <svg width="14" height="14" viewBox="-8 -8 16 16" aria-hidden>
            <polygon points="0,-6.8 6.8,0 0,6.8 -6.8,0" fill="#FFF" stroke="#000" strokeWidth="1.4" />
          </svg>
          편곡
        </li>
        <li className="inline-flex items-center gap-1.5">
          <svg width="14" height="14" viewBox="-8 -8 16 16" aria-hidden>
            <rect x="-5.5" y="-5.5" width="11" height="11" rx="2.5" fill="#F2F2F4" stroke="#000" strokeWidth="2" />
          </svg>
          프로듀서
        </li>
        <li className="inline-flex items-center gap-1.5">
          <svg width="14" height="14" viewBox="-8 -8 16 16" aria-hidden>
            <circle r="6.2" fill="#FFF" stroke="#000" strokeWidth="1.4" strokeDasharray="1.4 2.2" />
          </svg>
          가수
        </li>
        <li className="inline-flex items-center gap-1.5">
          <svg width="14" height="14" viewBox="-8 -8 16 16" aria-hidden>
            <rect x="-5.5" y="-5.5" width="11" height="11" rx="1.5" fill="#111" />
            <circle r="1.6" fill="#FFF" />
          </svg>
          담은 곡
        </li>
      </ul>
    </div>
  );
}
