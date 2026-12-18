/**
 * Limits on guessing the password (and setup and two-step codes): per sender, and for
 * everyone together, so changing address doesn't buy more guesses. Browsers that signed in
 * before keep their own count. Also: the CSRF token check refuses odd tokens, never throws.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let saved: string | undefined;
beforeEach(() => {
  saved = process.env.JVINU_TRUST_PROXY;
  process.env.JVINU_TRUST_PROXY = "1"; // as on a jvinu Home, behind Caddy
  vi.resetModules(); // fresh counters for each test
});
afterEach(() => {
  if (saved === undefined) delete process.env.JVINU_TRUST_PROXY;
  else process.env.JVINU_TRUST_PROXY = saved;
});

const auth = () => import("../app/lib/server/auth");
const from = (address: string) => new Request("http://jvinu.test/api/auth/login", { headers: { "x-forwarded-for": address } });

describe("guessing the password", () => {
  it("stops one sender after 10 wrong tries", async () => {
    const { throttled, recordFailure } = await auth();
    for (let i = 0; i < 10; i++) recordFailure("address:203.0.113.7");
    expect(throttled("address:203.0.113.7")).toBe(true);
    expect(throttled("address:203.0.113.8")).toBe(false);
  });

  it("stops everyone once too many wrong tries came from many addresses", async () => {
    const { throttled, recordFailure, MAX_GLOBAL_FAILURES } = await auth();
    // Each address stays under its own limit; together they reach the shared one.
    for (let i = 0; i < MAX_GLOBAL_FAILURES; i++) recordFailure(`address:198.51.100.${i % 250}-${i}`);
    expect(throttled("address:192.0.2.1")).toBe(true);
  });

  it("still lets a browser that signed in before try, on its own count", async () => {
    const { throttled, recordFailure, MAX_GLOBAL_FAILURES } = await auth();
    for (let i = 0; i < MAX_GLOBAL_FAILURES; i++) recordFailure(`address:a-${i}`);
    expect(throttled("device:owners-laptop")).toBe(false);
    for (let i = 0; i < 10; i++) recordFailure("device:owners-laptop");
    expect(throttled("device:owners-laptop")).toBe(true);
  });

  it("counts an IPv6 sender's whole /64 as one address", async () => {
    const { clientAddress } = await auth();
    const one = clientAddress(from("2001:db8:1234:5678::1"));
    expect(clientAddress(from("2001:db8:1234:5678:ffff:ffff:ffff:ffff"))).toBe(one);
    expect(clientAddress(from("2001:0db8:1234:5678:0:0:0:abcd"))).toBe(one);
    expect(clientAddress(from("[2001:db8:1234:5678::9]"))).toBe(one);
    expect(clientAddress(from("2001:db8:1234:5679::1"))).not.toBe(one);
    // IPv4, plain or mapped into IPv6, stays the one address.
    expect(clientAddress(from("203.0.113.7"))).toBe("203.0.113.7");
    expect(clientAddress(from("::ffff:203.0.113.7"))).toBe("203.0.113.7");
  });

  it("keeps a bounded number of counters, however many addresses try", async () => {
    const { recordFailure, trackedSenders, MAX_TRACKED_SENDERS } = await auth();
    for (let i = 0; i < MAX_TRACKED_SENDERS + 500; i++) recordFailure(`address:flood-${i}`);
    expect(trackedSenders()).toBeLessThanOrEqual(MAX_TRACKED_SENDERS + 1);
  });
});

describe("the CSRF token check", () => {
  it("accepts the right token and refuses others, odd characters included, without throwing", async () => {
    const { csrfMatches } = await auth();
    expect(csrfMatches("abc123", "abc123")).toBe(true);
    expect(csrfMatches("abc124", "abc123")).toBe(false);
    expect(csrfMatches("", "abc123")).toBe(false);
    // Same number of characters, more bytes: used to make timingSafeEqual throw (a 500).
    expect(() => csrfMatches("abc12é", "abc123")).not.toThrow();
    expect(csrfMatches("abc12é", "abc123")).toBe(false);
  });
});
