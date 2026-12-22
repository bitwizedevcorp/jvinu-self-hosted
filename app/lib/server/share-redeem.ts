import "server-only";
import { LINK_VISITOR, recordActivity } from "./activity";
import { StorageUserError } from "./drivers/types";
import { checkPassword, isUnlocked, openLink, overLimit, overServerLimit, refusal, unlockValue, type Refusal } from "./share-access";
import { keyInside } from "./share-browse";
import { servedFromCopy, shareDriverFor } from "./share-copies";
import { getConnection } from "./connections";
import { startDownload, startFolderDownload, type Delivery } from "./share-serve";
import { isFolderShare, type ShareLink } from "./shares";

export type Redemption = { refused: Refusal } | { link: ShareLink; name: string; delivery: Delivery };
export type Viewing = { refused: Refusal } | { link: ShareLink; protected: boolean };

/**
 * What opening a share link's page may show, without counting a download (link previews in
 * chat apps open pages too): the page-view limits, then whether the link still works, and
 * whether it (still) asks for a password: `unlock` is the visitor's cookie. The steps before the password, in the same order as below.
 */
export async function viewLink(token: string, headers: Headers, unlock?: string): Promise<Viewing> {
  const busy = overLimit("page", token, headers);
  if (busy) return { refused: busy };
  const opened = await openLink(token);
  if ("code" in opened) return { refused: opened };
  const { link, passwordHash } = opened;
  return { link, protected: Boolean(passwordHash) && !isUnlocked(link, passwordHash!, unlock) };
}

/** Checks a shared folder's password without downloading anything; the right one gives the cookie's value. */
export async function unlockLink(token: string, password: string, headers: Headers): Promise<{ refused: Refusal } | { unlock: string }> {
  const busy = overLimit("page", token, headers);
  if (busy) return { refused: busy };
  const opened = await openLink(token);
  if ("code" in opened) return { refused: opened };
  const wrong = await checkPassword(opened.link, opened.passwordHash, password, headers);
  if (wrong) return { refused: wrong };
  return { unlock: unlockValue(opened.link, opened.passwordHash ?? "") };
}

/**
 * Turns a share link into one download, or says why not — every check in its order:
 *
 * 1. the per-address and per-link download limits;
 * 2. the link exists and still works (not expired, used up or revoked), then the overall limit;
 * 3. the password, when it has one, with backoff for wrong guesses — or the cookie that says
 *    it was given already;
 * 4. the connection is still there;
 * 5. the bytes, from the share bucket's copy once it's ready — the original until then, or
 *    if the copy has gone; for a folder, a zip of what's in it now — counting one download only once the file is known to be there;
 * 6. the download goes in the connection's history.
 *
 * `path` picks one file ("day 1/a.jpg") or folder ("day 1/") inside a shared folder; without
 * it, everything shared.
 *
 * A file that's gone reads as "gone"; losing the race for the last download, as "used up".
 * The caller turns the answer into a response: a redirect, the bytes, or the refusal.
 */
export async function redeemLink(
  token: string,
  password: string | null,
  headers: Headers,
  { path = "", unlock }: { path?: string; unlock?: string } = {},
): Promise<Redemption> {
  const busy = overLimit("download", token, headers);
  if (busy) return { refused: busy };
  const opened = await openLink(token);
  if ("code" in opened) return { refused: opened };
  const serverBusy = overServerLimit("download");
  if (serverBusy) return { refused: serverBusy };
  const { link, passwordHash } = opened;
  if (!passwordHash || !isUnlocked(link, passwordHash, unlock)) {
    const wrong = await checkPassword(link, passwordHash, password, headers);
    if (wrong) return { refused: wrong };
  }
  const key = path ? keyInside(link, path) : link.key;
  if (key === null) return { refused: refusal("gone") };
  const wantsFolder = key.endsWith("/");

  const original = await shareDriverFor(link.connectionId);
  if (!original) return { refused: refusal("gone") };
  let delivery: Delivery;
  try {
    const connection = wantsFolder ? await getConnection(link.connectionId) : null;
    if (connection === undefined) return { refused: refusal("gone") };
    const copy = isFolderShare(link) ? null : await servedFromCopy(link);
    delivery = connection
      ? await startFolderDownload(link, connection, original, key)
      : copy
        ? await startDownload(link, copy.driver, copy.key).catch((error) => {
            if (error instanceof StorageUserError && error.status === 404) return startDownload(link, original);
            throw error;
          })
        : await startDownload(link, original, key);
  } catch (error) {
    if (error instanceof StorageUserError && error.status === 404) return { refused: refusal("gone") };
    if (error instanceof StorageUserError && error.status === 413) return { refused: refusal("too-big") };
    if (error instanceof StorageUserError && error.status === 410) return { refused: refusal("used-up") };
    throw error;
  }
  await recordActivity({ connectionId: link.connectionId, actor: LINK_VISITOR, action: "link-downloaded", target: key, detail: { linkId: link.id } });
  const name = path ? key.split("/").filter(Boolean).pop()! : link.meta.name;
  return { link, name, delivery };
}
