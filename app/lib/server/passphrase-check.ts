import "server-only";
import { timingSafeEqual } from "node:crypto";
import { deriveKey, KEY_MATERIAL } from "./crypt";

/**
 * Whether a passphrase (and rclone salt, if one was used) gives an encrypted connection's
 * key. Lets people check they still have the right passphrase while the server can still
 * read their files, before they ever need it to recover them. The comparison takes the
 * same time whether it matches or not.
 */
export async function passphraseMatches(stored: Uint8Array, passphrase: string, salt?: string): Promise<boolean> {
  if (!passphrase) return false;
  // Every connection keeps the whole key material; a 32-byte content key is checked the same way.
  if (stored.length !== KEY_MATERIAL && stored.length !== 32) return false;
  const derived = (await deriveKey(passphrase, salt || undefined)).subarray(0, stored.length);
  return timingSafeEqual(derived, Buffer.from(stored));
}

/** Wrong passphrases allowed before waits begin; each later one doubles the wait. */
export const FREE_PASSPHRASE_MISSES = 5;
export const passphraseMissKey = (connectionId: string) => `passphrase:${connectionId}`;
