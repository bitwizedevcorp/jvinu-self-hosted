/**
 * "Test your passphrase" compares a passphrase (and rclone salt) with a connection's stored
 * key material, without storing anything.
 */
import { describe, expect, it } from "vitest";
import { deriveKey } from "../app/lib/server/crypt";
import { passphraseMatches } from "../app/lib/server/passphrase-check";

describe("passphrase check", () => {
  it("matches the passphrase that made the key, and nothing else", async () => {
    const stored = await deriveKey("a passphrase for this test only");
    expect(await passphraseMatches(stored, "a passphrase for this test only")).toBe(true);
    expect(await passphraseMatches(stored, "a passphrase for this test onlY")).toBe(false);
    expect(await passphraseMatches(stored, "")).toBe(false);
  });

  it("needs the salt when one was used", async () => {
    const stored = await deriveKey("rclone password", "rclone salt");
    expect(await passphraseMatches(stored, "rclone password", "rclone salt")).toBe(true);
    expect(await passphraseMatches(stored, "rclone password")).toBe(false);
    expect(await passphraseMatches(stored, "rclone password", "other salt")).toBe(false);
  });

  it("checks a 32-byte content key the same way", async () => {
    const stored = (await deriveKey("short key test passphrase")).subarray(0, 32);
    expect(await passphraseMatches(stored, "short key test passphrase")).toBe(true);
    expect(await passphraseMatches(stored, "something else entirely")).toBe(false);
  });

  it("refuses key material of an unexpected size", async () => {
    expect(await passphraseMatches(new Uint8Array(16), "anything at all")).toBe(false);
  });
});
