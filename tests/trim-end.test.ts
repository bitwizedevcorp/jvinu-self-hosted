import { describe, expect, it } from "vitest";
import { trimEndOf } from "../app/lib/trim-end";

describe("trimEndOf", () => {
  it("removes a run of the given characters from the end, and nothing else", () => {
    expect(trimEndOf("https://example.com/files///", "/")).toBe("https://example.com/files");
    expect(trimEndOf("a/b", "/")).toBe("a/b");
    expect(trimEndOf("///", "/")).toBe("");
    expect(trimEndOf("", "/")).toBe("");
    expect(trimEndOf("abc==", "=")).toBe("abc");
    expect(trimEndOf("select 1 ; ;\n", "; \t\r\n")).toBe("select 1");
  });

  it("takes time in proportion to the string, however many of the characters it holds", () => {
    // What makes /\/+$/ slow: long runs of slashes that don't end the string.
    const hostile = `${"/".repeat(50_000)}x`.repeat(4);
    const started = performance.now();
    expect(trimEndOf(hostile, "/")).toBe(hostile);
    expect(trimEndOf(`${hostile}${"/".repeat(50_000)}`, "/")).toBe(hostile);
    expect(performance.now() - started).toBeLessThan(200);
  });
});
