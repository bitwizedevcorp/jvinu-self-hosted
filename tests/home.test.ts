/**
 * jvinu Home (docker compose --profile home): its settings, the master key from the data
 * volume, and the first-boot bootstrap of the Photos and Documents storage.
 *
 * The bootstrap tests run against a real, freshly started Garage, as bundled-storage.test.ts
 * does, and need its admin token:
 *
 *   JVINU_TEST_HOME_GARAGE_TOKEN=… JVINU_TEST_HOME_GARAGE_ADMIN=http://localhost:13903 \
 *   JVINU_TEST_HOME_GARAGE_S3=http://localhost:13900 npm test -- home
 *
 * They create the buckets "photos" and "documents": use a Garage of their own.
 */
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const KEYS = ["JVINU_SECRET", "JVINU_SECRET_FILE", "JVINU_HOME_FILE", "JVINU_DOMAIN", "JVINU_PUBLIC_URL", "JVINU_TRUST_PROXY", "JVINU_DATA_DIR"] as const;
const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));

function freshDir() {
  return mkdtempSync(path.join(tmpdir(), "jvinu-home-"));
}

describe("jvinu Home settings", () => {
  let dir: string;
  beforeEach(() => {
    dir = freshDir();
    for (const key of KEYS) delete process.env[key];
    process.env.JVINU_DATA_DIR = dir;
    vi.resetModules();
  });
  afterEach(() => {
    for (const key of KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });
  const home = () => import("../app/lib/server/home");
  const markHome = () => {
    writeFileSync(path.join(dir, "home"), "");
    process.env.JVINU_HOME_FILE = path.join(dir, "home");
  };

  it("changes nothing without the home marker", async () => {
    process.env.JVINU_HOME_FILE = path.join(dir, "home"); // set by compose, but no file
    const { applyHomeDefaults, homeMode, homeWarning } = await home();
    applyHomeDefaults();
    expect(homeMode()).toBe(false);
    expect(homeWarning()).toBeNull();
    expect(process.env.JVINU_PUBLIC_URL).toBeUndefined();
    expect(process.env.JVINU_TRUST_PROXY).toBeUndefined();
  });

  it("reads the master key from the data volume, but JVINU_SECRET wins", async () => {
    const file = path.join(dir, "secret");
    writeFileSync(file, "k".repeat(64) + "\n", { mode: 0o600 });
    process.env.JVINU_SECRET_FILE = file;
    (await home()).applyHomeDefaults();
    expect(process.env.JVINU_SECRET).toBe("k".repeat(64));

    process.env.JVINU_SECRET = "from-the-env-file-0123456789abcdef0123456789";
    (await home()).applyHomeDefaults();
    expect(process.env.JVINU_SECRET).toBe("from-the-env-file-0123456789abcdef0123456789");
  });

  it("leaves the key unset when there's no file, so the usual message shows", async () => {
    process.env.JVINU_SECRET_FILE = path.join(dir, "missing");
    (await home()).applyHomeDefaults();
    expect(process.env.JVINU_SECRET).toBeUndefined();
  });

  it("with a domain: https at that domain, behind Caddy, no warning", async () => {
    markHome();
    process.env.JVINU_DOMAIN = "Cloud.Example.com";
    const { applyHomeDefaults, homeWarning } = await home();
    applyHomeDefaults();
    expect(process.env.JVINU_PUBLIC_URL).toBe("https://cloud.example.com");
    expect(process.env.JVINU_TRUST_PROXY).toBe("1");
    expect(homeWarning()).toBeNull();
  });

  it("without a domain: no public address (links use the browser's), and the app warns", async () => {
    markHome();
    const { applyHomeDefaults, homeWarning } = await home();
    applyHomeDefaults();
    // A share link opened from http://192.168.1.20 must not point at the recipient's localhost.
    expect(process.env.JVINU_PUBLIC_URL).toBeUndefined();
    expect(homeWarning()).toMatch(/plain http/);
  });

  it("points the setup link at Caddy's port 80, not jvinu's own 3001, without a domain", async () => {
    markHome();
    process.env.PORT = "3001"; // scripts/start.mjs on a jvinu Home
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      (await home()).applyHomeDefaults();
      (await import("../app/lib/server/first-run")).announceSetup(true);
      const printed = log.mock.calls.flat().join("\n");
      expect(printed).toContain("http://localhost/login?setup=");
      expect(printed).not.toContain(":3001");
    } finally {
      log.mockRestore();
      delete process.env.PORT;
    }
  });

  it("keeps a public URL that .env sets", async () => {
    markHome();
    process.env.JVINU_DOMAIN = "cloud.example.com";
    process.env.JVINU_PUBLIC_URL = "https://files.example.org";
    (await home()).applyHomeDefaults();
    expect(process.env.JVINU_PUBLIC_URL).toBe("https://files.example.org");
  });

  it("asks for Photos and Documents on a jvinu Home, and one bucket elsewhere", async () => {
    process.env.JVINU_STORAGE_ADMIN_URL = "http://garage:3903";
    process.env.JVINU_STORAGE_ADMIN_TOKEN = "token";
    try {
      expect((await import("../app/lib/server/bundled-storage")).bundledConfig()?.buckets).toEqual([{ name: "My storage", bucket: "my-files" }]);
      markHome();
      vi.resetModules();
      expect((await import("../app/lib/server/bundled-storage")).bundledConfig()?.buckets).toEqual([
        { name: "Photos", bucket: "photos" },
        { name: "Documents", bucket: "documents" },
      ]);
    } finally {
      delete process.env.JVINU_STORAGE_ADMIN_URL;
      delete process.env.JVINU_STORAGE_ADMIN_TOKEN;
    }
  });

  it("writes bootstrap.json whole, readable only by jvinu, with no secrets", async () => {
    const { homeBootstrapped, writeBootstrapRecord } = await home();
    expect(homeBootstrapped()).toBe(false);
    writeBootstrapRecord({ buckets: ["photos", "documents"] });
    const file = path.join(dir, "bootstrap.json");
    expect(homeBootstrapped()).toBe(true);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(existsSync(`${file}.tmp`)).toBe(false);
    const record = JSON.parse(readFileSync(file, "utf8"));
    expect(record).toMatchObject({ version: 1, buckets: ["photos", "documents"] });
    expect(Object.keys(record).sort()).toEqual(["buckets", "completedAt", "version"]);
  });

  it("does nothing on a server that isn't a jvinu Home", async () => {
    const { bootstrapHome } = await import("../app/lib/server/home-bootstrap");
    expect(await bootstrapHome({ attempts: 1 })).toBe(false);
    expect(existsSync(path.join(dir, "bootstrap.json"))).toBe(false);
  });
});

/* ---- The first boot against a real Garage --------------------------------------------- */

const ADMIN = process.env.JVINU_TEST_HOME_GARAGE_ADMIN || "http://localhost:13903";
const S3 = process.env.JVINU_TEST_HOME_GARAGE_S3 || "http://localhost:13900";
const TOKEN = process.env.JVINU_TEST_HOME_GARAGE_TOKEN || "";
const up = Boolean(TOKEN) && (await fetch(`${ADMIN}/health`, { signal: AbortSignal.timeout(2000) }).then(() => true, () => false));

describe.skipIf(!up)("jvinu Home first boot", () => {
  let dir: string;
  const admin = { adminUrl: ADMIN, token: TOKEN };

  beforeAll(() => {
    dir = freshDir();
    writeFileSync(path.join(dir, "home"), "");
    process.env.JVINU_DATA_DIR = dir;
    process.env.JVINU_HOME_FILE = path.join(dir, "home");
    process.env.JVINU_SECRET = "home-bootstrap-test-secret-0123456789abcdef";
    process.env.JVINU_STORAGE_ADMIN_URL = ADMIN;
    process.env.JVINU_STORAGE_S3_URL = S3;
    process.env.JVINU_STORAGE_ADMIN_TOKEN = TOKEN;
  });

  /** A fresh process on the same data: module state gone, database and files kept. */
  const restart = async () => {
    vi.resetModules();
    const { bootstrapHome } = await import("../app/lib/server/home-bootstrap");
    const connections = await import("../app/lib/server/connections");
    const { garage } = await import("../app/lib/server/bundled-storage");
    return { bootstrapHome, garage, ...connections };
  };
  const bootstrapFile = () => path.join(dir, "bootstrap.json");
  type KeyInfo = { accessKeyId: string; buckets: { globalAliases: string[] }[] };
  const ourKeys = async (garage: Awaited<ReturnType<typeof restart>>["garage"]) =>
    (await garage<{ id: string; name: string }[]>(admin, "ListKeys")).filter((key) => key.name === "jvinu");

  it("crashes part-way: no bootstrap.json, and the next start finishes the job", async () => {
    // Garage fails as the second bucket is reached, as if the process died there.
    const realFetch = globalThis.fetch;
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      if (String(input).endsWith("/v2/GetBucketInfo?globalAlias=documents")) {
        return Promise.resolve(new Response("simulated crash", { status: 500 }));
      }
      return realFetch(input, init);
    });
    try {
      const { bootstrapHome, listConnections } = await restart();
      expect(await bootstrapHome({ attempts: 1 })).toBe(false);
      expect(existsSync(bootstrapFile())).toBe(false);
      // What got done before the "crash" is kept: Photos is there, Documents isn't.
      expect((await listConnections()).map((item) => item.name)).toEqual(["Photos"]);
    } finally {
      spy.mockRestore();
    }

    const { bootstrapHome, listConnections, garage } = await restart();
    expect(await bootstrapHome({ attempts: 3, pauseMs: 10 })).toBe(true);
    expect(existsSync(bootstrapFile())).toBe(true);
    const all = await listConnections();
    expect(all.map((item) => [item.name, item.bucket, item.managed])).toEqual([
      ["Photos", "photos", "bundled-storage"],
      ["Documents", "documents", "bundled-storage"],
    ]);
    expect(await ourKeys(garage)).toHaveLength(1);
  });

  it("uses one key, allowed into Photos and Documents only", async () => {
    const { garage, listConnections } = await restart();
    const [key] = await ourKeys(garage);
    const info = await garage<KeyInfo>(admin, `GetKeyInfo?id=${encodeURIComponent(key.id)}`);
    expect(info.buckets.flatMap((bucket) => bucket.globalAliases).sort()).toEqual(["documents", "photos"]);
    for (const connection of await listConnections()) {
      expect(connection.credentials).toMatchObject({ kind: "s3", accessKeyId: info.accessKeyId });
    }
  });

  it("stores files in each, through the same path the app uses", async () => {
    const { listConnections } = await restart();
    const { driverFor } = await import("../app/lib/server/drivers");
    for (const connection of await listConnections()) {
      const driver = driverFor(connection);
      await driver.write(`hello-${connection.bucket}.txt`, new TextEncoder().encode(connection.name));
      expect(await new Response((await driver.read(`hello-${connection.bucket}.txt`)).stream).text()).toBe(connection.name);
      await driver.remove([`hello-${connection.bucket}.txt`]);
    }
  });

  it("runs again without changing anything", async () => {
    const before = readFileSync(bootstrapFile(), "utf8");
    const { bootstrapHome, listConnections, garage } = await restart();
    const connectionsBefore = await listConnections();
    expect(await bootstrapHome({ attempts: 1 })).toBe(true);
    expect(readFileSync(bootstrapFile(), "utf8")).toBe(before);
    expect((await listConnections()).map((item) => item.id)).toEqual(connectionsBefore.map((item) => item.id));
    expect(await ourKeys(garage)).toHaveLength(1);
    const buckets = await garage<{ globalAliases: string[] }[]>(admin, "ListBuckets");
    expect(buckets.flatMap((bucket) => bucket.globalAliases).filter((alias) => alias === "photos" || alias === "documents").sort()).toEqual([
      "documents",
      "photos",
    ]);
  });

  it("keeps Photos and Documents from being removed", async () => {
    const { listConnections, toPublic } = await restart();
    for (const connection of await listConnections()) expect(toPublic(connection).managed).toBe(true);
  });
});
