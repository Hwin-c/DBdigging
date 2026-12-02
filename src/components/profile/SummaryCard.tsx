"use client";
import { Download } from "lucide-react";
import { useState } from "react";
import { Cover } from "@/components/swipe/Cover";
import { findCover } from "@/lib/preview";
import { formatPlayDuration, type ProfileTotals, type RankedPerson, type RankedSong } from "@/lib/profile";
import { PersonAvatar } from "./PersonAvatar";

function truncateText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let out = text;
  while (out.length > 1 && ctx.measureText(`${out}…`).width > maxWidth) {
    out = out.slice(0, -1);
  }
  return `${out}…`;
}

function firstChar(name: string): string {
  const t = name.trim();
  if (!t) return "?";
  const [ch] = Array.from(t);
  return (ch ?? "?").toUpperCase();
}

function loadCanvasImage(url: string | null | undefined, timeoutMs = 2500): Promise<HTMLImageElement | null> {
  if (!url) return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    const timer = setTimeout(() => {
      img.src = "";
      resolve(null);
    }, timeoutMs);
    img.onload = () => {
      clearTimeout(timer);
      resolve(img.naturalWidth > 0 ? img : null);
    };
    img.onerror = () => {
      clearTimeout(timer);
      resolve(null);
    };
    img.src = url;
  });
}

async function resolveSongCoverForCanvas(s: RankedSong): Promise<HTMLImageElement | null> {
  if (s.cover) {
    const direct = await loadCanvasImage(s.cover);
    if (direct) return direct;
  }
  if (s.isrc) {
    const dz = await findCover(s.isrc, { title: s.title }).catch(() => null);
    if (dz) {
      const img = await loadCanvasImage(dz);
      if (img) return img;
    }
  }
  if (s.releaseGroupId) {
    const caa = await loadCanvasImage(`https://coverartarchive.org/release-group/${s.releaseGroupId}/front-250`);
    if (caa) return caa;
  }
  return null;
}

function drawCircleAvatar(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement | null,
  name: string,
  cx: number,
  cy: number,
  r: number,
  font: (weight: number, px: number) => string,
) {
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = "#F2F2F4";
  ctx.fill();
  if (img) {
    ctx.clip();
    ctx.drawImage(img, cx - r, cy - r, r * 2, r * 2);
  } else {
    ctx.fillStyle = "#000000";
    ctx.font = font(700, Math.round(r * 0.85));
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(firstChar(name), cx, cy + 1);
  }
  ctx.restore();

  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.strokeStyle = "#000000";
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.restore();
}

function drawSquareCover(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement | null,
  x: number,
  y: number,
  size: number,
) {
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, size, size, 4);
  if (img) {
    ctx.clip();
    ctx.drawImage(img, x, y, size, size);
  } else {
    ctx.fillStyle = "#111111";
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x + size / 2, y + size / 2, 4, 0, Math.PI * 2);
    ctx.fillStyle = "#FFFFFF";
    ctx.fill();
  }
  ctx.restore();

  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, size, size, 4);
  ctx.strokeStyle = "#D4D4D4";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();
}

export function SummaryCard({
  userName,
  totals,
  topMakers,
  topSingers,
  topSongs,
  focusedName,
  sinceLabel,
}: {
  userName: string | null;
  totals: ProfileTotals;
  topMakers: RankedPerson[];
  topSingers: RankedPerson[];
  topSongs: RankedSong[];
  focusedName: string | null;
  sinceLabel?: string | null;
}) {
  const [saving, setSaving] = useState(false);

  const downloadImage = async () => {
    setSaving(true);
    try {
      const makersToShow = topMakers.slice(0, 3);
      const singersToShow = topSingers.slice(0, 3);
      const songsToShow = topSongs.slice(0, 3);

      const [makerImgs, singerImgs, songImgs] = await Promise.all([
        Promise.all(makersToShow.map((m) => loadCanvasImage(m.image))),
        Promise.all(singersToShow.map((s) => loadCanvasImage(s.image))),
        Promise.all(songsToShow.map((s) => resolveSongCoverForCanvas(s))),
      ]);

      const renderToCanvas = (withImages: boolean): HTMLCanvasElement | null => {
        const W = 960;
        const H = 1260;
        const canvas = document.createElement("canvas");
        canvas.width = W;
        canvas.height = H;
        const ctx = canvas.getContext("2d");
        if (!ctx) return null;

        const font = (weight: number, px: number) =>
          `${weight} ${px}px Pretendard, -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Noto Sans KR", sans-serif`;

        ctx.fillStyle = "#FFFFFF";
        ctx.fillRect(0, 0, W, H);
        ctx.strokeStyle = "#000000";
        ctx.lineWidth = 4;
        ctx.strokeRect(36, 36, W - 72, H - 72);
        ctx.strokeStyle = "#E5E5E5";
        ctx.lineWidth = 1.5;
        ctx.strokeRect(50, 50, W - 100, H - 100);

        const cx = W - 150;
        const cy = 148;
        ctx.beginPath();
        ctx.arc(cx, cy, 56, 0, Math.PI * 2);
        ctx.fillStyle = "#0A0A0A";
        ctx.fill();
        for (const r of [44, 34, 24]) {
          ctx.beginPath();
          ctx.arc(cx, cy, r, 0, Math.PI * 2);
          ctx.strokeStyle = "#2A2A2A";
          ctx.lineWidth = 1.2;
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.arc(cx, cy, 14, 0, Math.PI * 2);
        ctx.fillStyle = "#FFFFFF";
        ctx.fill();
        ctx.beginPath();
        ctx.arc(cx, cy, 3.5, 0, Math.PI * 2);
        ctx.fillStyle = "#000000";
        ctx.fill();

        ctx.fillStyle = "#6E6E73";
        ctx.font = font(600, 24);
        ctx.fillText("디비디깅 음악 프로필", 88, 118);

        ctx.fillStyle = "#000000";
        ctx.font = font(700, 48);
        const owner = userName ? `${userName}의 크레딧 노트` : "나의 크레딧 노트";
        ctx.fillText(truncateText(ctx, owner, 620), 88, 178);

        ctx.strokeStyle = "#000000";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(88, 224);
        ctx.lineTo(W - 88, 224);
        ctx.stroke();

        const stats = [
          { label: "탐색한 곡", val: `${totals.songsSeen}곡` },
          { label: "담은 곡", val: `${totals.kept}곡` },
          { label: "들은 시간", val: formatPlayDuration(totals.playMs) },
        ];
        stats.forEach((s, i) => {
          const x = 88 + i * 268;
          ctx.fillStyle = "#6E6E73";
          ctx.font = font(500, 22);
          ctx.fillText(s.label, x, 274);
          ctx.fillStyle = "#000000";
          ctx.font = font(700, 40);
          ctx.fillText(s.val, x, 326);
        });

        ctx.strokeStyle = "#E5E5E5";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(88, 362);
        ctx.lineTo(W - 88, 362);
        ctx.stroke();

        // Top 만든 사람 (원형 사진 포함)
        let y = 414;
        ctx.fillStyle = "#6E6E73";
        ctx.font = font(600, 22);
        ctx.fillText("내 음악을 자주 만든 사람", 88, y);
        y += 48;
        if (!makersToShow.length) {
          ctx.fillStyle = "#9A9A9E";
          ctx.font = font(400, 24);
          ctx.fillText("아직 집계된 크레딧 인물이 없어요", 88, y);
          y += 48;
        } else {
          makersToShow.forEach((m, idx) => {
            drawCircleAvatar(ctx, withImages ? makerImgs[idx] : null, m.name, 108, y - 9, 20, font);
            ctx.fillStyle = "#000000";
            ctx.font = font(700, 27);
            ctx.fillText(truncateText(ctx, `${idx + 1}. ${m.name}`, 430), 142, y);
            ctx.fillStyle = "#6E6E73";
            ctx.font = font(500, 21);
            const meta = `${m.roles.slice(0, 2).join("·")} · 담은 곡 ${m.keptSongs}곡`;
            ctx.fillText(meta, W - 88 - ctx.measureText(meta).width, y);
            y += 54;
          });
        }

        // Top 가수 (원형 사진 포함)
        y += 24;
        ctx.fillStyle = "#6E6E73";
        ctx.font = font(600, 22);
        ctx.fillText("자주 만난 가수", 88, y);
        y += 48;
        if (!singersToShow.length) {
          ctx.fillStyle = "#9A9A9E";
          ctx.font = font(400, 24);
          ctx.fillText("아직 집계된 가수가 없어요", 88, y);
          y += 48;
        } else {
          singersToShow.forEach((s, idx) => {
            drawCircleAvatar(ctx, withImages ? singerImgs[idx] : null, s.name, 108, y - 9, 20, font);
            ctx.fillStyle = "#000000";
            ctx.font = font(700, 27);
            ctx.fillText(truncateText(ctx, `${idx + 1}. ${s.name}`, 480), 142, y);
            ctx.fillStyle = "#6E6E73";
            ctx.font = font(500, 21);
            const meta = `담은 곡 ${s.keptSongs}곡`;
            ctx.fillText(meta, W - 88 - ctx.measureText(meta).width, y);
            y += 54;
          });
        }

        // Top 담은 곡 (정사각형 표지 포함, likes → 재생 시간 → 다시 듣기 순)
        y += 24;
        ctx.fillStyle = "#6E6E73";
        ctx.font = font(600, 22);
        ctx.fillText("가장 아끼는 담은 곡", 88, y);
        y += 48;
        if (!songsToShow.length) {
          ctx.fillStyle = "#9A9A9E";
          ctx.font = font(400, 24);
          ctx.fillText("아직 담은 곡이 없어요", 88, y);
        } else {
          songsToShow.forEach((s, idx) => {
            drawSquareCover(ctx, withImages ? songImgs[idx] : null, 88, y - 30, 40);
            ctx.fillStyle = "#000000";
            ctx.font = font(700, 25);
            ctx.fillText(truncateText(ctx, `${idx + 1}. ${s.title} — ${s.artist}`, 480), 142, y);
            ctx.fillStyle = "#6E6E73";
            ctx.font = font(500, 20);
            const meta =
              s.likes >= 2
                ? `좋아요 ${s.likes}`
                : s.playMs >= 1000
                  ? formatPlayDuration(s.playMs)
                  : s.fromLegacyNote
                    ? "재생 기록 없음"
                    : "담은 곡";
            ctx.fillText(meta, W - 88 - ctx.measureText(meta).width, y);
            y += 54;
          });
        }

        ctx.strokeStyle = "#E5E5E5";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(88, H - 132);
        ctx.lineTo(W - 88, H - 132);
        ctx.stroke();

        ctx.fillStyle = "#6E6E73";
        ctx.font = font(500, 20);
        if (focusedName) {
          ctx.fillText(`가장 오래 집중한 사람: ${focusedName}`, 88, H - 90);
        } else {
          ctx.fillText("만든 사람을 따라 파고드는 음악 디깅", 88, H - 90);
        }
        const brand = "db-digging.web.app";
        ctx.fillStyle = "#000000";
        ctx.font = font(700, 20);
        ctx.fillText(brand, W - 88 - ctx.measureText(brand).width, H - 90);

        return canvas;
      };

      let url: string | null = null;
      const primary = renderToCanvas(true);
      if (primary) {
        try {
          url = primary.toDataURL("image/png");
        } catch {
          const fallback = renderToCanvas(false);
          url = fallback ? fallback.toDataURL("image/png") : null;
        }
      }
      if (!url) return;
      const a = document.createElement("a");
      a.href = url;
      a.download = "dbdigging-profile.png";
      a.click();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="rounded-[4px] border-2 border-black bg-white p-5 md:p-6">
      <div className="flex items-start justify-between gap-3 border-b border-black pb-4">
        <div>
          <p className="text-[12px] text-[#6E6E73]">디비디깅 결산 카드</p>
          <h3 className="mt-0.5 text-[22px] font-bold tracking-[-0.03em] text-black">
            {userName ? `${userName}의 크레딧 노트` : "나의 크레딧 노트"}
          </h3>
        </div>
        <div aria-hidden className="vinyl flex h-11 w-11 shrink-0 items-center justify-center rounded-full">
          <div className="flex h-3.5 w-3.5 items-center justify-center rounded-full bg-white">
            <div className="h-1 w-1 rounded-full bg-black" />
          </div>
        </div>
      </div>

      <dl className="mt-4 grid grid-cols-3 gap-3 border-b border-[#EAEAEA] pb-4 tabular-nums">
        <div>
          <dt className="text-[12px] text-[#6E6E73]">탐색한 곡</dt>
          <dd className="mt-0.5 text-[20px] font-bold tracking-[-0.02em]">{totals.songsSeen}곡</dd>
        </div>
        <div>
          <dt className="text-[12px] text-[#6E6E73]">담은 곡</dt>
          <dd className="mt-0.5 text-[20px] font-bold tracking-[-0.02em]">{totals.kept}곡</dd>
        </div>
        <div>
          <dt className="text-[12px] text-[#6E6E73]">들은 시간</dt>
          <dd className="mt-0.5 text-[20px] font-bold tracking-[-0.02em]">{formatPlayDuration(totals.playMs)}</dd>
          {sinceLabel && <p className="mt-0.5 text-[11px] text-[#9A9A9E]">{sinceLabel}</p>}
        </div>
      </dl>

      <div className="mt-4 grid gap-5 md:grid-cols-2">
        <div>
          <p className="text-[12px] text-[#6E6E73]">자주 만든 사람</p>
          {topMakers.length === 0 ? (
            <p className="mt-1.5 text-[13px] text-[#9A9A9E]">곡을 담으면 채워집니다</p>
          ) : (
            <ol className="mt-2 space-y-2 text-[14px]">
              {topMakers.slice(0, 3).map((m, i) => (
                <li key={m.id} className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-2">
                    <PersonAvatar name={m.name} image={m.image} size={28} />
                    <span className="truncate font-semibold">
                      {i + 1}. {m.name}
                    </span>
                  </span>
                  <span className="shrink-0 text-[12px] text-[#6E6E73] tabular-nums">담은 곡 {m.keptSongs}곡</span>
                </li>
              ))}
            </ol>
          )}
        </div>
        <div>
          <p className="text-[12px] text-[#6E6E73]">가장 아끼는 담은 곡</p>
          {topSongs.length === 0 ? (
            <p className="mt-1.5 text-[13px] text-[#9A9A9E]">곡을 담으면 채워집니다</p>
          ) : (
            <ol className="mt-2 space-y-2 text-[14px]">
              {topSongs.slice(0, 3).map((s, i) => (
                <li key={s.id} className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-2">
                    <Cover
                      releaseGroupId={s.releaseGroupId ?? undefined}
                      isrc={s.isrc ?? undefined}
                      fallback={s.cover ?? undefined}
                      title={s.title}
                      artist={s.artist}
                      className="h-7 w-7 shrink-0 rounded-[2px]"
                    />
                    <span className="truncate font-semibold">
                      {i + 1}. {s.title}
                    </span>
                  </span>
                  <span className="shrink-0 text-[12px] text-[#6E6E73] tabular-nums">
                    {s.likes >= 2
                      ? `좋아요 ${s.likes}`
                      : s.playMs >= 1000
                        ? formatPlayDuration(s.playMs)
                        : s.fromLegacyNote
                          ? "재생 기록 없음"
                          : "담은 곡"}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>

      <div className="mt-5 flex items-center justify-between border-t border-[#EAEAEA] pt-3.5">
        <span className="text-[12px] text-[#9A9A9E]">db-digging.web.app</span>
        <button
          type="button"
          onClick={() => void downloadImage()}
          disabled={saving}
          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full bg-black px-4 text-[13px] font-semibold text-white disabled:opacity-50"
        >
          <Download className="h-3.5 w-3.5" />
          {saving ? "저장 중…" : "이미지로 저장"}
        </button>
      </div>
    </div>
  );
}
