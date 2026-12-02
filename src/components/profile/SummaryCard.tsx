"use client";
import { Download } from "lucide-react";
import { useState } from "react";
import { formatPlayDuration, type ProfileTotals, type RankedPerson, type RankedSong } from "@/lib/profile";

function truncateText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let out = text;
  while (out.length > 1 && ctx.measureText(`${out}…`).width > maxWidth) {
    out = out.slice(0, -1);
  }
  return `${out}…`;
}

export function SummaryCard({
  userName,
  totals,
  topMakers,
  topSingers,
  topSongs,
  focusedName,
}: {
  userName: string | null;
  totals: ProfileTotals;
  topMakers: RankedPerson[];
  topSingers: RankedPerson[];
  topSongs: RankedSong[];
  focusedName: string | null;
}) {
  const [saving, setSaving] = useState(false);

  const downloadImage = () => {
    setSaving(true);
    try {
      const W = 960;
      const H = 1200;
      const canvas = document.createElement("canvas");
      canvas.width = W;
      canvas.height = H;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const font = (weight: number, px: number) =>
        `${weight} ${px}px Pretendard, -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Noto Sans KR", sans-serif`;

      // 배경 및 LP 슬리브 테두리
      ctx.fillStyle = "#FFFFFF";
      ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = "#000000";
      ctx.lineWidth = 4;
      ctx.strokeRect(36, 36, W - 72, H - 72);
      ctx.strokeStyle = "#E5E5E5";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(50, 50, W - 100, H - 100);

      // 오른쪽 위 작은 레코드판 모티프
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

      // 제목
      ctx.fillStyle = "#6E6E73";
      ctx.font = font(600, 24);
      ctx.fillText("디비디깅 음악 프로필", 88, 118);

      ctx.fillStyle = "#000000";
      ctx.font = font(700, 48);
      const owner = userName ? `${userName}의 크레딧 노트` : "나의 크레딧 노트";
      ctx.fillText(truncateText(ctx, owner, 620), 88, 178);

      // 구분선
      ctx.strokeStyle = "#000000";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(88, 224);
      ctx.lineTo(W - 88, 224);
      ctx.stroke();

      // 요약 수치 3칸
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

      // Top 만든 사람
      let y = 418;
      ctx.fillStyle = "#6E6E73";
      ctx.font = font(600, 22);
      ctx.fillText("내 음악을 자주 만든 사람", 88, y);
      y += 46;
      const makersToShow = topMakers.slice(0, 3);
      if (!makersToShow.length) {
        ctx.fillStyle = "#9A9A9E";
        ctx.font = font(400, 24);
        ctx.fillText("아직 집계된 크레딧 인물이 없어요", 88, y);
        y += 44;
      } else {
        makersToShow.forEach((m, idx) => {
          ctx.fillStyle = "#000000";
          ctx.font = font(700, 28);
          ctx.fillText(truncateText(ctx, `${idx + 1}. ${m.name}`, 480), 88, y);
          ctx.fillStyle = "#6E6E73";
          ctx.font = font(500, 22);
          const meta = `${m.roles.slice(0, 2).join("·")} · 담은 곡 ${m.keptSongs}곡`;
          ctx.fillText(meta, W - 88 - ctx.measureText(meta).width, y);
          y += 48;
        });
      }

      // Top 가수
      y += 28;
      ctx.fillStyle = "#6E6E73";
      ctx.font = font(600, 22);
      ctx.fillText("자주 만난 가수", 88, y);
      y += 46;
      const singersToShow = topSingers.slice(0, 3);
      if (!singersToShow.length) {
        ctx.fillStyle = "#9A9A9E";
        ctx.font = font(400, 24);
        ctx.fillText("아직 집계된 가수가 없어요", 88, y);
        y += 44;
      } else {
        singersToShow.forEach((s, idx) => {
          ctx.fillStyle = "#000000";
          ctx.font = font(700, 28);
          ctx.fillText(truncateText(ctx, `${idx + 1}. ${s.name}`, 520), 88, y);
          ctx.fillStyle = "#6E6E73";
          ctx.font = font(500, 22);
          const meta = `담은 곡 ${s.keptSongs}곡`;
          ctx.fillText(meta, W - 88 - ctx.measureText(meta).width, y);
          y += 48;
        });
      }

      // Top 곡
      y += 28;
      ctx.fillStyle = "#6E6E73";
      ctx.font = font(600, 22);
      ctx.fillText("오래 들은 곡", 88, y);
      y += 46;
      const songsToShow = topSongs.slice(0, 3);
      if (!songsToShow.length) {
        ctx.fillStyle = "#9A9A9E";
        ctx.font = font(400, 24);
        ctx.fillText("아직 들은 곡 기록이 없어요", 88, y);
      } else {
        songsToShow.forEach((s, idx) => {
          ctx.fillStyle = "#000000";
          ctx.font = font(700, 26);
          ctx.fillText(truncateText(ctx, `${idx + 1}. ${s.title} — ${s.artist}`, 560), 88, y);
          ctx.fillStyle = "#6E6E73";
          ctx.font = font(500, 21);
          const meta = formatPlayDuration(s.playMs);
          ctx.fillText(meta, W - 88 - ctx.measureText(meta).width, y);
          y += 46;
        });
      }

      // 하단 서명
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

      const url = canvas.toDataURL("image/png");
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
        {/* 작은 LP 원반 모티프 */}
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
        </div>
      </dl>

      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <div>
          <p className="text-[12px] text-[#6E6E73]">자주 만든 사람</p>
          {topMakers.length === 0 ? (
            <p className="mt-1 text-[13px] text-[#9A9A9E]">곡을 담으면 채워집니다</p>
          ) : (
            <ol className="mt-1.5 space-y-1 text-[14px]">
              {topMakers.slice(0, 3).map((m, i) => (
                <li key={m.id} className="flex items-baseline justify-between gap-2">
                  <span className="truncate font-semibold">
                    {i + 1}. {m.name}
                  </span>
                  <span className="shrink-0 text-[12px] text-[#6E6E73] tabular-nums">담은 곡 {m.keptSongs}곡</span>
                </li>
              ))}
            </ol>
          )}
        </div>
        <div>
          <p className="text-[12px] text-[#6E6E73]">오래 들은 곡</p>
          {topSongs.length === 0 ? (
            <p className="mt-1 text-[13px] text-[#9A9A9E]">미리듣기를 재생하면 채워집니다</p>
          ) : (
            <ol className="mt-1.5 space-y-1 text-[14px]">
              {topSongs.slice(0, 3).map((s, i) => (
                <li key={s.id} className="flex items-baseline justify-between gap-2">
                  <span className="truncate font-semibold">
                    {i + 1}. {s.title}
                  </span>
                  <span className="shrink-0 text-[12px] text-[#6E6E73] tabular-nums">{formatPlayDuration(s.playMs)}</span>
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
          onClick={downloadImage}
          disabled={saving}
          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full bg-black px-4 text-[13px] font-semibold text-white disabled:opacity-50"
        >
          <Download className="h-3.5 w-3.5" />
          이미지로 저장
        </button>
      </div>
    </div>
  );
}
