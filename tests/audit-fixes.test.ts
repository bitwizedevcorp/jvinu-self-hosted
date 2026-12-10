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
