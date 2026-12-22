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

describe("redeeming a link to a folder", () => {
  const folders = memoryDriver({
    "trips/rome/a.txt": "ciao",
    "trips/rome/day 1/b.txt": "ruins",
    "trips/rome-secret.txt": "not shared",
    "trips/romeo/c.txt": "not shared either",
    "empty/": "",
  });
  beforeAll(async () => {
    const { insertConnection } = await import("../app/lib/server/connections");
    await insertConnection({
      id: "folders",
      presetId: "s3",
      name: "Folders",
      bucket: "folders",
      region: "us-east-1",
      credentials: { kind: "s3", accessKeyId: "test", secretAccessKey: "test" },
      readOnly: true,
      createdBy: "alice",
      createdAt: new Date().toISOString(),
    });
    const { resolveDriversWith } = await import("../app/lib/server/share-copies");
    resolveDriversWith(async (id) => (id === "conn" ? files : id === "folders" ? folders : null));
  });
  const folderLink = async (key: string, options: { maxDownloads?: number; password?: string; connectionId?: string } = {}) =>
    (await import("../app/lib/server/shares")).createShareLink({
      connectionId: options.connectionId ?? "folders",
      key,
      createdBy: "alice",
      expiresAt: null,
      maxDownloads: options.maxDownloads ?? null,
      password: options.password,
      meta: { name: "rome", size: null },
    });

  it("gives one zip of that folder only, as it is now, counted as one download", async () => {
    const redeemLink = await redeem();
    const { zipResponse } = await import("../app/lib/server/zip-plan");
    const { token } = await folderLink("trips/rome/", { maxDownloads: 1 });
    folders.files.set("trips/rome/later.txt", new TextEncoder().encode("added after"));
    const got = await redeemLink(token, null, visitor());
    if (!("delivery" in got) || got.delivery.kind !== "zip") throw new Error("expected a zip");
    expect(got.delivery.plan.files.map((file) => file.path).sort()).toEqual(["rome/a.txt", "rome/day 1/b.txt", "rome/later.txt"]);
    const response = zipResponse(got.delivery.plan, got.delivery.driver);
    expect(response.headers.get("content-disposition")).toContain("rome.zip");
    const bytes = Buffer.from(await response.arrayBuffer());
    expect(bytes.subarray(0, 2).toString()).toBe("PK");
    expect(bytes.includes("not shared")).toBe(false);
    expect(await redeemLink(token, null, visitor())).toMatchObject({ refused: { code: "used-up" } });
  });

  it("asks for the password before anything is listed", async () => {
    const redeemLink = await redeem();
    const { token } = await folderLink("trips/rome/", { password: "open sesame" });
    folders.reset();
    expect(await redeemLink(token, "wrong", visitor())).toMatchObject({ refused: { code: "wrong-password" } });
    expect(folders.counters.lists).toBe(0);
    expect(await redeemLink(token, "open sesame", visitor())).toHaveProperty("delivery");
  });

  it("refuses an empty, missing or oversized folder without using up a download", async () => {
    const redeemLink = await redeem();
    const { getShareLink } = await import("../app/lib/server/shares");
    for (const key of ["empty/", "never/"]) {
      const { token, link } = await folderLink(key, { maxDownloads: 1 });
      expect(await redeemLink(token, null, visitor())).toMatchObject({ refused: { code: "gone" } });
      expect((await getShareLink(link.id))!.link.downloads).toBe(0);
    }
    const { token, link } = await folderLink("trips/rome/");
    process.env.JVINU_ZIP_MAX_GB = "0.000000001";
    try {
      expect(await redeemLink(token, null, visitor())).toMatchObject({ refused: { code: "too-big" } });
    } finally {
      delete process.env.JVINU_ZIP_MAX_GB;
    }
    expect((await getShareLink(link.id))!.link.downloads).toBe(0);
  });

  it("gives single files and subfolders, each counted, and nothing outside the folder", async () => {
    const redeemLink = await redeem();
    const { getShareLink } = await import("../app/lib/server/shares");
    const { token, link } = await folderLink("trips/rome/");
    const one = await redeemLink(token, null, visitor(), { path: "day 1/b.txt" });
    if (!("delivery" in one) || one.delivery.kind !== "stream") throw new Error("expected the file");
    expect(one.name).toBe("b.txt");
    expect(await new Response(one.delivery.object.stream).text()).toBe("ruins");
    const sub = await redeemLink(token, null, visitor(), { path: "day 1/" });
    if (!("delivery" in sub) || sub.delivery.kind !== "zip") throw new Error("expected a zip");
    expect(sub.delivery.plan.files.map((file) => file.path)).toEqual(["day 1/b.txt"]);
    expect((await getShareLink(link.id))!.link.downloads).toBe(2);

    for (const path of ["../rome-secret.txt", "day 1/../../rome-secret.txt", "..\\rome-secret.txt", "%2e%2e/rome-secret.txt", "/trips/rome-secret.txt", "../romeo/", "nope.txt"])
      expect(await redeemLink(token, null, visitor(), { path })).toMatchObject({ refused: { code: "gone" } });
    expect((await getShareLink(link.id))!.link.downloads).toBe(2);
    // A link to one file can't be used to reach another.
    const single = await folderLink("trips/rome/a.txt");
    expect(await redeemLink(single.token, null, visitor(), { path: "day 1/b.txt" })).toMatchObject({ refused: { code: "gone" } });
  });

  it("lists one level at a time, only inside the folder", async () => {
    const { listShared } = await import("../app/lib/server/share-browse");
    const { link } = await folderLink("trips/rome/");
    const top = await listShared(link, "");
    if (!("entries" in top)) throw new Error("expected a listing");
    expect(top.entries.map((entry) => [entry.kind, entry.path])).toEqual([["folder", "day 1/"], ["file", "a.txt"], ["file", "later.txt"]]);
    expect(await listShared(link, "day 1/")).toMatchObject({ entries: [{ name: "b.txt", path: "day 1/b.txt", size: 5 }] });
    for (const path of ["../", "../romeo/", "/", "a.txt"]) expect(await listShared(link, path)).toHaveProperty("problem");
  });

  it("remembers a right password for that link only, until it expires", async () => {
    const { redeemLink, unlockLink, viewLink } = await import("../app/lib/server/share-redeem");
    const { findShareByToken } = await import("../app/lib/server/shares");
    const { isUnlocked, UNLOCK_SECONDS } = await import("../app/lib/server/share-access");
    const mine = await folderLink("trips/rome/", { password: "open sesame" });
    const other = await folderLink("trips/romeo/", { password: "open sesame" });
    expect(await unlockLink(mine.token, "wrong", visitor())).toMatchObject({ refused: { code: "wrong-password" } });
    const opened = await unlockLink(mine.token, "open sesame", visitor());
    if (!("unlock" in opened)) throw new Error("expected it to unlock");
    const { unlock } = opened;
    expect(await viewLink(mine.token, visitor())).toMatchObject({ protected: true });
    expect(await viewLink(mine.token, visitor(), unlock)).toMatchObject({ protected: false });
    expect(await viewLink(other.token, visitor(), unlock)).toMatchObject({ protected: true });
    expect(await redeemLink(mine.token, null, visitor(), { path: "a.txt", unlock })).toHaveProperty("delivery");
    expect(await redeemLink(other.token, null, visitor(), { path: "c.txt", unlock })).toMatchObject({ refused: { code: "password-needed" } });

    const { link, passwordHash } = (await findShareByToken(mine.token))!;
    expect(isUnlocked(link, passwordHash!, unlock, Date.now() + (UNLOCK_SECONDS + 1) * 1000)).toBe(false);
    const [expires, mac] = unlock.split(".");
    expect(isUnlocked(link, passwordHash!, `${Number(expires) + 1000}.${mac}`)).toBe(false);
  });

  it("stops when the connection is gone", async () => {
    const redeemLink = await redeem();
    const { token } = await folderLink("trips/rome/", { connectionId: "removed" });
    expect(await redeemLink(token, null, visitor())).toMatchObject({ refused: { code: "gone" } });
  });
});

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
