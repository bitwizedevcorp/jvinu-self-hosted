import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { connection } from "next/server";
import { FileGlyph } from "../../components/file-glyph";
import { ChevronRight, DownloadIcon, LockIcon } from "../../components/icons";
import { Wordmark } from "../../components/wordmark";
import { REFUSALS, SHARE_COOKIE, type RefusalCode } from "../../lib/server/share-access";
import { listShared, type SharedListing } from "../../lib/server/share-browse";
import { viewLink } from "../../lib/server/share-redeem";
import { isFolderShare } from "../../lib/server/shares";
import { describeFile, formatBytes } from "../../lib/storage";

export const metadata: Metadata = {
  title: "Shared with you",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

const isCode = (value: unknown): value is RefusalCode => typeof value === "string" && value in REFUSALS;

function availability(expiresAt: string | null): string {
  if (!expiresAt) return "No expiry date";
  const left = Date.parse(expiresAt) - Date.now();
  const hours = Math.round(left / 3600_000);
  const relative =
    left < 3600_000 ? "less than an hour" : hours < 48 ? `${hours} more hour${hours === 1 ? "" : "s"}` : `${Math.round(hours / 24)} more days`;
  const exact = new Date(expiresAt).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });
  return `Available for ${relative} (until ${exact} UTC)`;
}

/**
 * What someone opening a share link sees: the file and a Download button — or why the
 * link no longer works. Opening the page never counts as a download (link previews in
 * chat apps open it too); only the button does. A protected link shows nothing about
 * the file until the password is given. A shared folder can be looked through, and files
 * downloaded one by one; its password is asked for once, then remembered by a cookie.
 */
export default async function SharedFilePage({ params, searchParams }: PageProps<"/s/[token]">) {
  await connection(); // per request: the link's state changes as it's used
  const { token } = await params;
  const query = await searchParams;
  const opened = await viewLink(token, await headers(), (await cookies()).get(SHARE_COOKIE)?.value);
  const problem = isCode(query.e) ? REFUSALS[query.e] : null;
  const wait = typeof query.wait === "string" && /^\d{1,5}$/.test(query.wait) ? Number(query.wait) : 0;

  const path = typeof query.path === "string" ? query.path : "";
  const after = typeof query.after === "string" && query.after ? query.after : undefined;
  let browsing = false;
  let body: React.ReactNode;
  if ("refused" in opened) {
    body = (
      <div className="mt-7 text-center">
        <h1 className="text-[17px] font-semibold text-ink">{opened.refused.code === "busy" ? "One moment" : "This link doesn't work"}</h1>
        <p role="alert" className="mt-2 text-[14px] leading-relaxed text-ink-muted">
          {opened.refused.message}
        </p>
      </div>
    );
  } else {
    const { link, protected: protectedLink } = opened;
    const isFolder = isFolderShare(link);
    const left = link.maxDownloads === null ? null : link.maxDownloads - link.downloads;
    const listing = isFolder && !protectedLink ? await listShared(link, path, after) : null;
    browsing = listing !== null;
    body = (
      <>
        {protectedLink ? (
          <div className="mt-7 text-center">
            <span className="mx-auto flex size-12 items-center justify-center rounded-2xl bg-accent-soft text-accent-strong">
              <LockIcon size={22} />
            </span>
            <h1 className="mt-4 text-[17px] font-semibold text-ink">Something was shared with you</h1>
            <p className="mt-1.5 text-[13.5px] text-ink-muted">Enter the password you were given to {isFolder ? "open" : "download"} it.</p>
          </div>
        ) : (
          <div className="mt-7 flex items-center gap-3.5 rounded-2xl border border-line bg-surface px-4 py-3.5">
            <FileGlyph preview={isFolder ? "folder" : describeFile(link.meta.name).preview} size={44} />
            <div className="min-w-0">
              <h1 className="truncate text-[15px] font-semibold text-ink" title={link.meta.name}>
                {link.meta.name}
              </h1>
              <p className="tnum text-[12.5px] text-ink-muted">
                {isFolder ? "Shared folder" : describeFile(link.meta.name).type}
                {link.meta.size !== null ? ` · ${formatBytes(link.meta.size)}` : ""}
              </p>
            </div>
          </div>
        )}

        {problem ? (
          <p role="alert" className="mt-4 rounded-xl border border-danger/30 bg-danger/10 px-3.5 py-2.5 text-[13px] text-ink">
            {problem.message}
            {wait ? ` Try again in ${wait < 90 ? `${wait} seconds` : `${Math.ceil(wait / 60)} minutes`}.` : ""}
          </p>
        ) : null}

        {listing ? <FolderListing token={token} root={link.meta.name} path={path} listing={listing} paged={Boolean(after)} /> : null}

        <form
          method="post"
          action={`/s/${encodeURIComponent(token)}/${isFolder && protectedLink ? "unlock" : "download"}`}
          className="mt-5 space-y-3"
          hidden={listing !== null && ("problem" in listing || (!listing.entries.length && !after))}
        >
          {isFolder && path ? <input type="hidden" name="path" value={path} /> : null}
          {protectedLink ? (
            <div>
              <label htmlFor="share-password" className="block text-[11px] font-semibold uppercase tracking-[0.12em] text-ink-faint">
                Password
              </label>
              <input
                id="share-password"
                name="password"
                type="password"
                required
                autoFocus // NOSONAR: focuses the first field of the dialog or form the user just opened
                autoComplete="off"
                className="mt-1.5 h-11 w-full rounded-xl border border-line bg-surface px-3.5 text-[14.5px] text-ink outline-none transition focus:border-accent focus:ring-[3px] focus:ring-accent-ring"
              />
            </div>
          ) : null}
          <button
            type="submit"
            className="spring inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-action text-[14.5px] font-semibold text-on-action shadow-card transition hover:bg-action-hover active:scale-[0.99]"
          >
            {isFolder && protectedLink ? <LockIcon size={17} /> : <DownloadIcon size={17} />}
            {!isFolder ? "Download" : protectedLink ? "Open folder" : path ? "Download this folder (zip)" : "Download all (zip)"}
          </button>
        </form>

        <p className="tnum mt-4 text-center text-[12px] leading-relaxed text-ink-faint">
          {availability(link.expiresAt)}
          {left !== null ? ` · ${left} download${left === 1 ? "" : "s"} left${isFolder ? " (each file or zip is one)" : ""}` : ""}
        </p>
      </>
    );
  }

  return (
    <main className="flex min-h-dvh items-center justify-center px-4 py-10">
      <div className={`material w-full rounded-2xl border border-line p-7 shadow-panel ${browsing ? "max-w-[640px]" : "max-w-[420px]"}`}>
        <div className="text-center">
          <Wordmark className="text-[24px] text-ink" />
        </div>
        {body}
      </div>
    </main>
  );
}

/** One level of a shared folder: folders open, files download. Plain links and forms, so it works without scripts. */
function FolderListing({
  token,
  root,
  path,
  listing,
  paged,
}: {
  token: string;
  root: string;
  path: string;
  listing: SharedListing;
  /** Not the first page of this folder. */
  paged: boolean;
}) {
  const page = `/s/${encodeURIComponent(token)}`;
  const hrefTo = (to: string, after?: string) => {
    const query = new URLSearchParams();
    if (to) query.set("path", to);
    if (after) query.set("after", after);
    return query.size ? `${page}?${query}` : page;
  };
  const segments = path.split("/").slice(0, -1);
  return (
    <div className="mt-4">
      {segments.length ? (
        <nav aria-label="Breadcrumb" className="mb-2 flex flex-wrap items-center gap-1 text-[13px] text-ink-muted">
          {[root, ...segments].map((name, index) => (
            <span key={index} className="flex min-w-0 items-center gap-1">
              {index ? <ChevronRight size={12} /> : null}
              {index === segments.length ? (
                <span aria-current="page" className="max-w-48 truncate font-medium text-ink">
                  {name}
                </span>
              ) : (
                <a href={hrefTo(segments.slice(0, index).map((part) => `${part}/`).join(""))} className="max-w-48 truncate hover:text-ink hover:underline">
                  {name}
                </a>
              )}
            </span>
          ))}
        </nav>
      ) : null}
      {"problem" in listing ? (
        <p role="alert" className="rounded-xl border border-line px-4 py-6 text-center text-[13.5px] text-ink-muted">
          {listing.problem}
        </p>
      ) : listing.entries.length === 0 ? (
        <p className="rounded-xl border border-line px-4 py-6 text-center text-[13.5px] text-ink-muted">
          {paged ? "Nothing more here." : "This folder is empty."}
        </p>
      ) : (
        <ul aria-label="Files and folders" className="scroll-quiet max-h-[50dvh] overflow-y-auto rounded-xl border border-line bg-surface">
          {listing.entries.map((entry) => {
            const row = "flex w-full items-center gap-3 px-3.5 py-2.5 text-left transition hover:bg-surface-sunken focus-visible:outline-offset-[-3px]";
            const content = (
              <>
                <FileGlyph preview={entry.kind === "folder" ? "folder" : describeFile(entry.name).preview} size={30} radius={8} />
                <span className="min-w-0 flex-1 truncate text-[14px] font-medium text-ink" title={entry.name}>
                  {entry.name}
                </span>
                {entry.size !== null ? <span className="tnum shrink-0 text-[12px] text-ink-faint">{formatBytes(entry.size)}</span> : null}
                <span className="shrink-0 text-ink-faint">{entry.kind === "folder" ? <ChevronRight size={15} /> : <DownloadIcon size={15} />}</span>
              </>
            );
            return (
              <li key={entry.path} className="border-b border-line last:border-b-0">
                {entry.kind === "folder" ? (
                  <a href={hrefTo(entry.path)} aria-label={`Open folder ${entry.name}`} className={row}>
                    {content}
                  </a>
                ) : (
                  <form method="post" action={`${page}/download`}>
                    <input type="hidden" name="path" value={entry.path} />
                    <button type="submit" aria-label={`Download ${entry.name}`} className={`${row} cursor-pointer`}>
                      {content}
                    </button>
                  </form>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {"entries" in listing && (listing.next || paged) ? (
        <div className="mt-2 flex justify-between text-[13px] font-medium text-accent-strong">
          {paged ? <a href={hrefTo(path)} className="hover:underline">Back to the start</a> : <span />}
          {listing.next ? <a href={hrefTo(path, listing.next)} className="hover:underline">More files</a> : null}
        </div>
      ) : null}
    </div>
  );
}
