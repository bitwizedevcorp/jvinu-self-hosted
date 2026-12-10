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
