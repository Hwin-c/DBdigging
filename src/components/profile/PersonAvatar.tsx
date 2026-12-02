"use client";
import clsx from "clsx";
import { useEffect, useState } from "react";
import { twMerge } from "tailwind-merge";

function firstChar(name: string): string {
  const t = name.trim();
  if (!t) return "?";
  const [ch] = Array.from(t);
  return (ch ?? "?").toUpperCase();
}

/**
 * 사람 원형 아바타:
 * - image 주소가 있고 로드에 성공하면 원형 사진
 * - 없거나 실패하면 이름 첫 글자 흑백 원
 */
export function PersonAvatar({
  name,
  image,
  size = 40,
  className,
}: {
  name: string;
  image?: string | null;
  size?: number;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [image]);

  const showImg = !!image && !failed;
  const fontSize = Math.max(11, Math.round(size * 0.4));

  return (
    <span
      style={{ width: size, height: size }}
      className={twMerge(
        clsx(
          "relative inline-flex shrink-0 select-none items-center justify-center overflow-hidden rounded-full border border-[#D4D4D4] bg-[#F2F2F4] font-bold text-black",
          className,
        ),
      )}
    >
      {showImg ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={image!}
          alt=""
          draggable={false}
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className="h-full w-full object-cover"
        />
      ) : (
        <span style={{ fontSize }} className="leading-none tracking-[-0.02em]">
          {firstChar(name)}
        </span>
      )}
    </span>
  );
}
