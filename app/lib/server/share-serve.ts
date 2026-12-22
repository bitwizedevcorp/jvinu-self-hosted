import "server-only";
import { StorageUserError, type ObjectBody, type StorageDriver } from "./drivers/types";
import { effectiveType } from "./mime";
import { claimDownload, type ShareLink } from "./shares";
import { planZip, type ZipPlan } from "./zip-plan";
import type { StoredConnection } from "./connections";

/**
 * Handing a shared file to whoever holds the link: the provider's own signed link where it
 * can make one (the bytes then never pass through this server), otherwise the bytes
 * streamed through this app — OCI, Dropbox, OneDrive, My storage without a public URL,
 * and encrypted connections.
 */

/** How long a handed-off provider link lasts: long enough to start, short enough not to matter. */
export const HANDOFF_SECONDS = 300;

export type Delivery = { kind: "redirect"; url: string } | { kind: "stream"; object: ObjectBody } | { kind: "zip"; plan: ZipPlan; driver: StorageDriver };

const usedUp = () => new StorageUserError("This link has reached its download limit.", 410);

/**
 * Counts one download and says how to deliver it. Nothing is counted for a file that's no
 * longer there; a download that loses the race for the last slot is refused.
 */
export async function startDownload(link: ShareLink, driver: StorageDriver, key = link.key): Promise<Exclude<Delivery, { kind: "zip" }>> {
  const signed = await driver.signedUrl(key, true, HANDOFF_SECONDS);
  if (signed) {
    if (driver.head) await driver.head(key); // a 404 here, before anything is counted
    if (!(await claimDownload(link.id))) throw usedUp();
    return { kind: "redirect", url: signed };
  }
  const object = await driver.read(key);
  if (!(await claimDownload(link.id))) {
    await object.stream.cancel().catch(() => {});
    throw usedUp();
  }
  return { kind: "stream", object };
}

/** What a zip of this folder would hold; paths in it start with the folder's own name. */
export function planFolder(
  connection: Pick<StoredConnection, "id" | "presetId" | "endpoint">,
  driver: StorageDriver,
  key: string,
  userId: string,
): Promise<ZipPlan> {
  const parent = key.slice(0, key.lastIndexOf("/", key.length - 2) + 1);
  return planZip({ connection, driver, userId, items: [{ key, kind: "folder" }], base: parent, name: key.slice(parent.length, -1) });
}

/**
 * A shared folder (or one inside it) as one zip of what's in it now. It counts as one download, and only once
 * the zip is known to be possible: a folder that's gone (or empty) is a 404, one past the
 * zip limits a 413, and neither uses up a download.
 */
export async function startFolderDownload(
  link: ShareLink,
  connection: Pick<StoredConnection, "id" | "presetId" | "endpoint">,
  driver: StorageDriver,
  key = link.key,
): Promise<Delivery> {
  const plan = await planFolder(connection, driver, key, link.createdBy);
  if (!plan.files.length) throw new StorageUserError("That folder is empty or gone.", 404);
  if (!(await claimDownload(link.id))) throw usedUp();
  return { kind: "zip", plan, driver };
}

const ACTIVE = /html|svg|xml|xsl|javascript|ecmascript/i;

/** A download, never a page: always an attachment, and nothing a browser would run. */
export function attachmentResponse(object: ObjectBody, name: string): Response {
  const type = effectiveType(name, object.contentType);
  const headers = new Headers({
    "content-type": ACTIVE.test(type) ? "application/octet-stream" : type,
    "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
    "content-security-policy": "default-src 'none'; sandbox",
    "x-content-type-options": "nosniff",
    "cache-control": "private, no-store",
    "referrer-policy": "no-referrer",
  });
  if (object.size !== undefined) headers.set("content-length", String(object.size));
  return new Response(object.stream, { headers });
}
