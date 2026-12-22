"use client";

import Link from "next/link";
import { useState, useSyncExternalStore } from "react";
import { NOTICE_KEY } from "../lib/cookies";
import { CookieIcon } from "./icons";

function subscribe(listener: () => void) {
  // Closed in another tab: close here too.
  window.addEventListener("storage", listener);
  return () => window.removeEventListener("storage", listener);
}

function read(): boolean {
  try {
    return localStorage.getItem(NOTICE_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * Says what jvinu's cookies are for, until it's closed. Every cookie is needed to sign in,
 * so there's nothing to accept or refuse: it informs, and links to the full list.
 */
export function CookieNotice() {
  // The server can't know, so nothing renders until the browser has said.
  const seen = useSyncExternalStore(subscribe, read, () => true);
  const [closed, setClosed] = useState(false);
  if (seen || closed) return null;

  function close() {
    try {
      localStorage.setItem(NOTICE_KEY, "1");
    } catch {
      // Storage blocked: closed for this visit only.
    }
    setClosed(true);
  }

  return (
    <section
      aria-label="Cookies"
      className="tray-in flex items-center gap-3 rounded-2xl bg-surface-raised/85 px-4 py-3 text-[13px] text-ink shadow-card backdrop-blur-md sm:rounded-full sm:py-2"
    >
      <CookieIcon size={18} className="shrink-0 text-ink-muted max-sm:hidden" />
      <p>
        Cookies keep you signed in.{" "}
        <Link href="/cookies" className="font-medium text-accent-strong underline underline-offset-2">
          Details
        </Link>
      </p>
      <button
        type="button"
        onClick={close}
        className="spring shrink-0 rounded-full bg-accent-soft px-3 py-1.5 font-semibold text-accent-strong transition hover:bg-accent/20 active:scale-[0.97]"
      >
        Got it
      </button>
    </section>
  );
}
