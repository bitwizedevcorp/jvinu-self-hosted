/**
 * Encrypted connections remember how their names are stored: connections saved before names
 * could be encrypted keep readable names, and a new one with encrypted names keeps that
 * through a restart, sealed with the rest of its key.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";

beforeAll(() => {
  process.env.JVINU_DATA_DIR = mkdtempSync(path.join(tmpdir(), "jvinu-crypt-connection-"));
  process.env.JVINU_SECRET = "crypt-connection-test-secret-0123456789abcdef";
});

describe("encrypted connections and their names", () => {
  it("keeps each connection's naming through a restart", async () => {
    const { deriveKey } = await import("../app/lib/server/crypt");
    const connections = await import("../app/lib/server/connections");
    const key = await deriveKey("a passphrase for this test only");
    const base = {
      presetId: "s3" as const,
      bucket: "b",
      region: "us-east-1",
      credentials: { kind: "s3" as const, accessKeyId: "a", secretAccessKey: "s" },
      readOnly: false,
      createdBy: "admin",
      createdAt: new Date().toISOString(),
    };
    await connections.insertConnection({ ...base, id: connections.newConnectionId(), name: "Readable names", crypt: { key } });
    await connections.insertConnection({ ...base, id: connections.newConnectionId(), name: "Encrypted names", crypt: { key, names: "standard" } });

    vi.resetModules();
    const fresh = await import("../app/lib/server/connections");
    const byName = Object.fromEntries((await fresh.listConnections()).map((item) => [item.name, item]));
    expect(byName["Readable names"].crypt).toEqual({ key });
    expect(byName["Encrypted names"].crypt).toEqual({ key, names: "standard" });
    expect(fresh.toPublic(byName["Readable names"])).toMatchObject({ encrypted: true, encryptedNames: false });
    expect(fresh.toPublic(byName["Encrypted names"])).toMatchObject({ encrypted: true, encryptedNames: true });
  });
});
