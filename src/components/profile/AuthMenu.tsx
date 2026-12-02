"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { signInWithGoogle, signOutUser, subscribeProfile, type ProfileSnapshot } from "@/lib/profile";
import { player } from "@/lib/preview";

export function useProfileSnapshot(): ProfileSnapshot {
  const [snap, setSnap] = useState<ProfileSnapshot>(() => ({
    authReady: false,
    loadingRemote: false,
    user: null,
    state: {
      mergeId: "ssr",
      createdAt: 0,
      lastSeenAt: 0,
      totals: { songsSeen: 0, kept: 0, playMs: 0, sessions: 0 },
      songs: {},
      people: {},
      sessions: {},
    },
  }));
  useEffect(() => subscribeProfile(setSnap), []);
  return snap;
}

export function AuthMenu({ currentPath = "/" }: { currentPath?: "/" | "/me" }) {
  const { authReady, user } = useProfileSnapshot();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [imgErr, setImgErr] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setImgErr(false);
  }, [user?.photo]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!authReady) {
    return (
      <Link
        href="/me"
        aria-label="내 음악 프로필"
        onClick={() => {
          if (currentPath !== "/me") player.stop();
        }}
        className="flex h-9 w-9 items-center justify-center rounded-full border border-[#E5E5E5] bg-[#EDEDED] hover:border-black"
      />
    );
  }

  if (!user) {
    return (
      <button
        type="button"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await signInWithGoogle();
          } catch (e) {
            console.warn("[auth] sign-in failed", e);
          } finally {
            setBusy(false);
          }
        }}
        className="inline-flex min-h-[38px] items-center rounded-full border border-[#D4D4D4] bg-white px-3.5 text-[13px] font-medium text-black hover:border-black disabled:opacity-50"
      >
        Google로 로그인
      </button>
    );
  }

  const initial = (user.name || user.email || "나").trim().charAt(0).toUpperCase();

  return (
    <div ref={wrapRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label="내 음악 프로필 메뉴"
        title={user.name ?? "내 계정"}
        className="flex h-9 w-9 items-center justify-center overflow-hidden rounded-full border border-[#D4D4D4] bg-[#F5F5F6] text-[13px] font-semibold text-black hover:border-black focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black"
      >
        {user.photo && !imgErr ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={user.photo}
            alt=""
            referrerPolicy="no-referrer"
            onError={() => setImgErr(true)}
            className="h-full w-full object-cover"
          />
        ) : (
          <span>{initial}</span>
        )}
      </button>

      {open && (
        <div
          role="menu"
          className="absolute right-0 top-11 z-40 min-w-[168px] rounded-xl border border-[#E5E5E5] bg-white py-1.5 shadow-[0_10px_28px_-12px_rgba(0,0,0,0.28)]"
        >
          {user.name && (
            <p className="truncate border-b border-[#EFEFEF] px-3.5 py-2 text-[12px] text-[#6E6E73]">{user.name}</p>
          )}
          <Link
            href="/me"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              if (currentPath !== "/me") player.stop();
            }}
            className="block w-full px-3.5 py-2 text-left text-[13px] font-medium text-black hover:bg-[#F5F5F6]"
          >
            내 음악 프로필
          </Link>
          <button
            type="button"
            role="menuitem"
            onClick={async () => {
              setOpen(false);
              await signOutUser();
            }}
            className="block w-full px-3.5 py-2 text-left text-[13px] text-[#6E6E73] hover:bg-[#F5F5F6] hover:text-black"
          >
            로그아웃
          </button>
        </div>
      )}
    </div>
  );
}
