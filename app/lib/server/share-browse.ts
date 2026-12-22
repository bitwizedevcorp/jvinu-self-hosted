import "server-only";
import { StorageUserError } from "./drivers/types";
import { shareDriverFor } from "./share-copies";
import { isFolderShare, type ShareLink } from "./shares";

/**
 * Looking through a shared folder. Paths come from whoever holds the link and are relative
 * to the shared folder ("day 1/", "day 1/a.jpg"); nothing outside it can be named.
 */

/** "." or "..", written plainly or percent-encoded. */
const DOTS = /^(\.|%2e){1,2}$/i;

/** The key a relative path names inside a shared folder ("" is the folder itself); null when it isn't one. */
export function keyInside(link: Pick<ShareLink, "key">, relative: string): string | null {
  if (!isFolderShare(link)) return null;
  if (relative.startsWith("/") || relative.includes("\0") || relative.split(/[\\/]/).some((part) => DOTS.test(part))) return null;
  const key = link.key + relative;
  return Buffer.byteLength(key) <= 1024 ? key : null;
}

export type SharedEntry = { name: string; path: string; kind: "file" | "folder"; size: number | null };
export type SharedListing = { entries: SharedEntry[]; next: string | null } | { problem: string };

/**
 * One page of one level of a shared folder. The caller has already checked that the link
 * works and that its password, if any, was given.
 */
export async function listShared(link: ShareLink, relative: string, page?: string): Promise<SharedListing> {
  const prefix = keyInside(link, relative);
  if (prefix === null || !prefix.endsWith("/")) return { problem: "That folder isn't part of this link." };
  try {
    const driver = await shareDriverFor(link.connectionId);
    if (!driver) return { problem: "What was shared isn't there any more." };
    const listing = await driver.list(prefix, page);
    const byName = (a: SharedEntry, b: SharedEntry) => a.name.localeCompare(b.name, "en", { numeric: true });
    const folders = listing.folders.map((key): SharedEntry => ({
      name: key.slice(prefix.length, -1),
      path: key.slice(link.key.length),
      kind: "folder",
      size: null,
    }));
    const files = listing.files.map((file): SharedEntry => ({
      name: file.key.slice(prefix.length),
      path: file.key.slice(link.key.length),
      kind: "file",
      size: file.sizeUnknown ? null : file.size,
    }));
    return { entries: [...folders.sort(byName), ...files.sort(byName)], next: listing.nextToken ?? null };
  } catch (error) {
    // The provider's own words can name the bucket or endpoint: they're for the owner, not visitors.
    if (!(error instanceof StorageUserError)) console.error("[shares] couldn't list a shared folder", error);
    return { problem: "This folder couldn't be opened right now. Try again in a moment." };
  }
}
