/**
 * Fixes from the security audit of December 2026: each block names the weakness it closes.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

beforeAll(() => {
  process.env.JVINU_DATA_DIR = mkdtempSync(path.join(tmpdir(), "jvinu-audit-"));
  process.env.JVINU_SECRET = "audit-test-secret-0123456789abcdef0123456";
  delete process.env.JVINU_DATABASE_URL;
});

describe("writes already under way", () => {
  it("stop once their connection is made read-only or disconnected", async () => {
    const { trackWrites, revokeWrites } = await import("../app/lib/server/connection-changes");
    const { memoryDriver } = await import("./memory-driver");
    const files = memoryDriver({ "a.txt": "a" });
    // A job's driver, made when the job started.
    const running = trackWrites(files, "conn-revoked");
    await running.write("b.txt", new TextEncoder().encode("b"));
    revokeWrites("conn-revoked");
    await expect(running.write("c.txt", new TextEncoder().encode("c"))).rejects.toMatchObject({ status: 403 });
    await expect(running.copy("a.txt", "d.txt")).rejects.toMatchObject({ status: 403 });
    expect(await running.findFile("c.txt")).toBeNull();
    // Reading is untouched, and a request made afterwards is checked as usual by its own guard.
    expect(await running.findFile("a.txt")).not.toBeNull();
    await trackWrites(files, "conn-revoked").write("e.txt", new TextEncoder().encode("e"));
  });
});

describe("sessions", () => {
  const OIDC = {
    JVINU_OIDC_ISSUER: "https://idp.example.com",
    JVINU_OIDC_CLIENT_ID: "client-id",
    JVINU_OIDC_CLIENT_SECRET: "client-secret",
    JVINU_PUBLIC_URL: "https://storage.example.com",
  };
  const ENV = [...Object.keys(OIDC), "JVINU_OIDC_ALLOWED", "JVINU_OIDC_ALLOW_ANY", "JVINU_ADMIN_PASSWORD", "JVINU_DEMO", "JVINU_ADMINS", "JVINU_OIDC_TRUST_UNVERIFIED_EMAIL"];
  const clean = () => ENV.forEach((key) => delete process.env[key]);
  const auth = () => import("../app/lib/server/auth");

  it("end for the demo visitor once the demo is turned off", async () => {
    clean();
    const { stillAdmitted } = await auth();
    process.env.JVINU_DEMO = "1";
    expect(await stillAdmitted("demo", "password", null)).toBe(true);
    delete process.env.JVINU_DEMO;
    process.env.JVINU_ADMIN_PASSWORD = "a-long-enough-password";
    expect(await stillAdmitted("demo", "password", null)).toBe(false);
  });

  it("end for single sign-on accounts no longer allowed in, or once single sign-on is off", async () => {
    clean();
    const { stillAdmitted } = await auth();
    Object.assign(process.env, OIDC, { JVINU_OIDC_ALLOWED: "anna@example.com,@team.example.com" });
    expect(await stillAdmitted("oidc:1", "oidc", "anna@example.com")).toBe(true);
    expect(await stillAdmitted("oidc:2", "oidc", "bo@team.example.com")).toBe(true);
    process.env.JVINU_OIDC_ALLOWED = "@team.example.com";
    expect(await stillAdmitted("oidc:1", "oidc", "anna@example.com")).toBe(false);
    clean();
    process.env.JVINU_ADMIN_PASSWORD = "a-long-enough-password";
    expect(await stillAdmitted("oidc:2", "oidc", "bo@team.example.com")).toBe(false);
  });

  it("end for the password account once no admin password is in force", async () => {
    clean();
    const { stillAdmitted } = await auth();
    process.env.JVINU_ADMIN_PASSWORD = "a-long-enough-password";
    expect(await stillAdmitted("admin", "password", null)).toBe(true);
    // Single sign-on only now, and no password chosen in the browser.
    clean();
    Object.assign(process.env, OIDC, { JVINU_OIDC_ALLOW_ANY: "1" });
    expect(await stillAdmitted("admin", "password", null)).toBe(false);
  });

  it("keep an email the provider didn't verify away from the admin list", async () => {
    clean();
    const { oidcAdmission } = await auth();
    const anyone = { allowed: [], allowAny: true };
    expect(oidcAdmission({ email: "boss@example.com", email_verified: false }, anyone)).toEqual({ email: undefined });
    expect(oidcAdmission({ email: "boss@example.com", email_verified: true }, anyone)).toEqual({ email: "boss@example.com" });
    const listed = { allowed: ["boss@example.com"], allowAny: false };
    expect(oidcAdmission({ email: "boss@example.com" }, listed)).toBeNull();
    expect(oidcAdmission({ email: "boss@example.com", email_verified: true }, listed)).toEqual({ email: "boss@example.com" });
    process.env.JVINU_OIDC_TRUST_UNVERIFIED_EMAIL = "1";
    expect(oidcAdmission({ email: "boss@example.com" }, anyone)).toEqual({ email: "boss@example.com" });
    clean();
  });
});

describe("Parquet footers", () => {
  it("refuse to build millions of containers from a few bytes each", async () => {
    const { CompactReader, ThriftError } = await import("../app/lib/server/data/thrift");
    // Field 2, a list of 2,000,000 empty structs: one byte apiece.
    const count = 2_000_000;
    const size: number[] = [];
    for (let n = count; ; n = Math.floor(n / 128)) {
      if (n < 128) {
        size.push(n);
        break;
      }
      size.push((n & 0x7f) | 0x80);
    }
    const bytes = new Uint8Array([0x29, 0xfc, ...size, ...new Uint8Array(count), 0]);
    expect(() => new CompactReader(bytes).readStruct()).toThrow(ThriftError);
    expect(() => new CompactReader(bytes).readStruct()).toThrow(/too many/);
  });
});

describe("backup and restore", () => {
  it("hand Postgres its password in the environment, never on the command line", async () => {
    const { pgConnection } = await import("../scripts/pg-connection.mjs");
    const plain = pgConnection("postgres://jvinu:s%40cret@db:5432/jvinu?sslmode=require", {});
    expect(plain.url).toBe("postgres://jvinu@db:5432/jvinu?sslmode=require");
    expect(plain.env.PGPASSWORD).toBe("s@cret");
    const inQuery = pgConnection("postgresql://db/jvinu?user=jvinu&password=hunter2", {});
    expect(inQuery.url).not.toContain("hunter2");
    expect(inQuery.env.PGPASSWORD).toBe("hunter2");
    expect(pgConnection("postgres://db/jvinu", {}).env.PGPASSWORD).toBeUndefined();
  });

  it("find pg_dump, pg_restore and tar only in the system's own folders, whatever PATH says", async () => {
    const { fixedPath, pgConnection } = await import("../scripts/pg-connection.mjs");
    const planted = { PATH: "/tmp/evil:/home/me/bin", HOME: "/home/me" };
    expect(fixedPath(planted)).toEqual({ PATH: "/usr/bin:/bin", HOME: "/home/me" });
    expect(pgConnection("postgres://u:pw@db/jvinu", planted).env.PATH).toBe("/usr/bin:/bin");
  });

  it("run each tool by its full path, from a root-owned folder nobody else can write to", async () => {
    const { systemTool } = await import("../scripts/pg-connection.mjs");
    // tar is in /usr/bin or /bin on every system these scripts run on.
    expect(systemTool("tar")).toMatch(/^\/(usr\/)?bin\/tar$/);
    expect(systemTool("no-such-tool-anywhere")).toBeNull();
    // A tool in a folder an ordinary user owns is never used, even when it's the only one.
    const { chmodSync, mkdtempSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const path = await import("node:path");
    const folder = mkdtempSync(path.join(tmpdir(), "jvinu-tools-"));
    writeFileSync(path.join(folder, "pg_dump"), "#!/bin/sh\necho planted\n");
    chmodSync(path.join(folder, "pg_dump"), 0o755);
    expect(systemTool("pg_dump", [folder])).toBeNull();
  });
});

describe("stored content types", () => {
  it("are used only when they name one media type; otherwise the file name decides", async () => {
    const { effectiveType, isPdf } = await import("../app/lib/server/mime");
    expect(effectiveType("a.pdf", "application/pdf; x=1")).toBe("application/pdf; x=1");
    // Two types in one header: a browser may pick the second. The name decides instead.
    expect(effectiveType("a.pdf", "application/pdf;x=1, text/xsl")).toBe("application/pdf");
    expect(effectiveType("a.bin", "application/pdf, text/html")).toBe("application/octet-stream");
    expect(isPdf("application/pdf")).toBe(true);
    expect(isPdf("Application/PDF; charset=binary")).toBe(true);
    expect(isPdf("application/pdfx")).toBe(false);
    expect(isPdf("application/pdf, text/xsl")).toBe(false);
  });
});
