/**
 * Redeeming a share link, start to finish: limits, the link's state, the password, the
 * connection, and the bytes — through redeemLink, as the download route uses it.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { memoryDriver } from "./memory-driver";

beforeAll(() => {
  process.env.JVINU_DATA_DIR = mkdtempSync(path.join(tmpdir(), "jvinu-redeem-"));
  process.env.JVINU_SECRET = "redeem-test-secret-0123456789abcdef0123456789";
  delete process.env.JVINU_DATABASE_URL;
});

const files = memoryDriver({ "docs/report.pdf": "the report" });
const redeem = async () => (await import("../app/lib/server/share-redeem")).redeemLink;
const newLink = async (options: { maxDownloads?: number; password?: string; key?: string } = {}) =>
  (await import("../app/lib/server/shares")).createShareLink({
    connectionId: "conn",
    key: options.key ?? "docs/report.pdf",
    createdBy: "alice",
    expiresAt: null,
    maxDownloads: options.maxDownloads ?? null,
    password: options.password,
    meta: { name: "report.pdf", size: 10 },
  });
let address = 0;
const visitor = () => new Headers({ "x-forwarded-for": `198.51.100.${++address}` });

beforeAll(async () => {
  const { resolveDriversWith } = await import("../app/lib/server/share-copies");
  resolveDriversWith(async (id) => (id === "conn" ? files : null));
});
afterAll(async () => (await import("../app/lib/server/share-copies")).resolveDriversWith(null));

describe("redeeming a share link", () => {
  it("delivers the bytes, and counts each download up to the limit", async () => {
    const redeemLink = await redeem();
    const { token } = await newLink({ maxDownloads: 1 });
    const first = await redeemLink(token, null, visitor());
    if (!("delivery" in first) || first.delivery.kind !== "stream") throw new Error("expected the bytes");
    expect(await new Response(first.delivery.object.stream).text()).toBe("the report");
    expect(await redeemLink(token, null, visitor())).toMatchObject({ refused: { code: "used-up" } });
  });

  it("asks for the password, refuses a wrong one, and takes the right one", async () => {
    const redeemLink = await redeem();
    const { token } = await newLink({ password: "open sesame" });
    expect(await redeemLink(token, null, visitor())).toMatchObject({ refused: { code: "password-needed" } });
    expect(await redeemLink(token, "wrong", visitor())).toMatchObject({ refused: { code: "wrong-password" } });
    expect(await redeemLink(token, "open sesame", visitor())).toHaveProperty("delivery");
  });

  it("says the file is gone, without counting a download, and refuses unknown links", async () => {
    const redeemLink = await redeem();
    const { token } = await newLink({ key: "docs/deleted.pdf", maxDownloads: 1 });
    expect(await redeemLink(token, null, visitor())).toMatchObject({ refused: { code: "gone" } });
    expect(await redeemLink(token, null, visitor())).toMatchObject({ refused: { code: "gone" } });
    expect(await redeemLink("x".repeat(32), null, visitor())).toMatchObject({ refused: { code: "missing" } });
  });

  it("lets the page be viewed without using up a download, and says when it needs a password", async () => {
    const { redeemLink, viewLink } = await import("../app/lib/server/share-redeem");
    const { token } = await newLink({ maxDownloads: 1 });
    for (let i = 0; i < 3; i++) expect(await viewLink(token, visitor())).toMatchObject({ protected: false });
    expect(await redeemLink(token, null, visitor())).toHaveProperty("delivery");
    expect(await viewLink(token, visitor())).toMatchObject({ refused: { code: "used-up" } });

    const locked = await newLink({ password: "secret words" });
    expect(await viewLink(locked.token, visitor())).toMatchObject({ protected: true });
    expect(await viewLink("y".repeat(32), visitor())).toMatchObject({ refused: { code: "missing" } });
  });

  it("doesn't let made-up links use up the server's download allowance for real ones", async () => {
    const redeemLink = await redeem();
    const { token } = await newLink();
    for (let i = 0; i < 3100; i++) await redeemLink(`made-up-${i}`, null, new Headers({ "x-forwarded-for": `203.0.${i >> 8}.${i & 255}` }));
    expect(await redeemLink(token, null, visitor())).toHaveProperty("delivery");
  });

  it("allows only the free wrong guesses when they arrive all at once", async () => {
    const redeemLink = await redeem();
    const { token } = await newLink({ password: "the real one" });
    const guesser = new Headers({ "x-forwarded-for": "192.0.2.77" });
    const answers = await Promise.all(Array.from({ length: 20 }, (_, i) => redeemLink(token, `guess-${i}`, guesser)));
    const evaluated = answers.filter((answer) => "refused" in answer && answer.refused.code === "wrong-password");
    expect(evaluated.length).toBeLessThanOrEqual(5);
  });
});
