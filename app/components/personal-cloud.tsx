"use client";

import { useEffect, useRef, useState } from "react";
import { copyText } from "../lib/clipboard";
import { HomeLandscape } from "./home-landscape";
import { WEBSITE_URL } from "../lib/site";
import { ArrowRightIcon, CheckIcon, CloseIcon, ExternalIcon } from "./icons";

/** A house inside the cloud distinguishes Home from remote providers. */
export function HomeCloudIcon({ size = 24 }: { size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M10 24H8a6.5 6.5 0 0 1-.7-13A9 9 0 0 1 24.7 13 5.5 5.5 0 0 1 24 24h-2" />
      <path d="m9 19 7-6 7 6M11.5 17v8h9v-8M16 25v-4" />
    </svg>
  );
}

function CopyBlock({ value }: { value: string }) {
  const [message, setMessage] = useState("");
  return (
    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-surface-sunken px-3 py-2">
      <code className="whitespace-pre-wrap break-all text-[12px] text-ink">{value}</code>
      <button
        type="button"
        className="flex items-center gap-1 rounded-md p-1 text-[12px] font-medium text-accent-strong hover:underline"
        onClick={async () => setMessage((await copyText(value)) ? "Copied" : "Select and copy the text manually")}
      >
        {message === "Copied" ? <CheckIcon size={13} /> : null}
        <span aria-live="polite">{message || "Copy"}</span>
      </button>
    </div>
  );
}

export function PersonalCloudDialog({
  home, admin, locations, onOpen, onClose,
}: {
  home: boolean;
  admin: boolean;
  locations: { id: string; name: string }[];
  onOpen: (id: string) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      aria-labelledby="home-title"
      className="m-auto max-h-[90dvh] w-[min(500px,calc(100vw-2rem))] overflow-y-auto rounded-3xl border border-line bg-surface-raised p-6 text-ink shadow-panel backdrop:bg-black/30 backdrop:backdrop-blur-[3px] sm:p-8"
    >
      <div className="relative -mx-6 -mt-6 flex h-32 items-center overflow-hidden bg-canvas-deep px-6 sm:-mx-8 sm:-mt-8 sm:px-8">
        <HomeLandscape />
        <div className="relative flex items-center gap-2 font-display text-base font-semibold">
          <span className="text-accent"><HomeCloudIcon size={30} /></span>
          jvinu Home
        </div>
        <button type="button" aria-label="Close" onClick={() => ref.current?.close()} className="absolute right-3 top-3 flex size-8 items-center justify-center rounded-full bg-surface text-ink-muted hover:bg-surface-raised">
          <CloseIcon />
        </button>
      </div>
      <h2 id="home-title" className="mt-4 text-balance text-2xl font-semibold leading-tight tracking-[-0.035em]">
        {home ? "Your personal cloud" : "Turn jvinu into your personal cloud"}
      </h2>
      <p className="mt-2 text-sm leading-relaxed text-ink-muted">
        {home
          ? "jvinu Home is enabled. Photos and Documents use this server’s disk space."
          : "Store files on your own disk. jvinu Home adds Photos and Documents to your sidebar and sets up HTTPS for your domain."}
      </p>
      {home ? (
        <div className="mt-5 space-y-1">
          {locations.length ? locations.map((location) => (
            <button
              type="button"
              key={location.id}
              onClick={() => {
                ref.current?.close();
                onOpen(location.id);
              }}
              className="flex w-full items-center justify-between rounded-xl bg-surface-sunken px-4 py-3 text-sm font-medium hover:bg-accent-soft"
            >
              {location.name}
              <ArrowRightIcon />
            </button>
          )) : (
            <p className="text-sm text-ink-muted">Home storage hasn&rsquo;t connected yet. Refresh the dashboard after the server finishes setup.</p>
          )}
        </div>
      ) : admin ? (
        <div className="mt-5 space-y-4 border-t border-line pt-5 text-[13px] leading-relaxed text-ink-muted">
          <p>Use Linux with Docker Compose 2.24 or later. Point your domain at this server and make sure ports 80 and 443 are free. If you already use a proxy, plan the switch before restarting.</p>
          <div>
            <h3 className="mb-1 font-semibold text-ink">1. Update your existing .env file</h3>
            Preserve <code>JVINU_SECRET</code> and your other settings. Replace the example domain with yours. If you use the proxy or storage profile, switch it to home.
            <CopyBlock value={"COMPOSE_PROFILES=home\nJVINU_DOMAIN=cloud.example.com"} />
          </div>
          <div>
            <h3 className="mb-1 font-semibold text-ink">2. Restart from the jvinu Compose directory</h3>
            <CopyBlock value="docker compose up -d" />
          </div>
          <p>Open your HTTPS domain instead of port 3000. Home mode persists on the data volume. Your existing files stay in place.</p>
        </div>
      ) : (
        <p className="mt-4 text-sm text-ink-muted">Ask the server administrator to enable Home here, or set it up on your own machine.</p>
      )}
      <a
        href={`${WEBSITE_URL}/#home-server`}
        target="_blank"
        rel="noreferrer"
        className="mt-6 inline-flex items-center gap-1.5 text-[13px] font-semibold text-accent-strong hover:underline"
      >
        Set up a new server <ExternalIcon size={14} />
      </a>
    </dialog>
  );
}
