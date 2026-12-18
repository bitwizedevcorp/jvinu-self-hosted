import "server-only";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * jvinu Home: `docker compose --profile home` turns a server into a home server, with
 * jvinu, its own storage (Garage) and HTTPS (Caddy). The profile's init step leaves a
 * marker in the data volume (storage/init-home.sh); with it, jvinu
 *
 *   - reads its master key from the data volume when .env doesn't set one,
 *   - is reached only through Caddy (scripts/start.mjs moves it off the published port),
 *   - makes Photos and Documents storage instead of the single "My storage",
 *   - writes bootstrap.json once that storage is ready.
 *
 * Without the marker none of this happens: jvinu behaves as it always has.
 */

/** The buckets a jvinu Home starts with, each shown as its own connection. */
export const HOME_BUCKETS = [
  { name: "Photos", bucket: "photos" },
  { name: "Documents", bucket: "documents" },
] as const;

const dataDir = () => process.env.JVINU_DATA_DIR || "/data";

export function homeMode(): boolean {
  const marker = process.env.JVINU_HOME_FILE;
  return Boolean(marker) && existsSync(marker!);
}

/** The domain Caddy serves, or "" when none was set (plain http on the local network). */
export function homeDomain(): string {
  return (process.env.JVINU_DOMAIN ?? "").trim().toLowerCase();
}

/** Shown in the app on a jvinu Home with no domain: it's only on plain http. */
export function homeWarning(): string | null {
  if (!homeMode() || homeDomain()) return null;
  return "No domain is set, so jvinu is served over plain http: use it only on your own network. Set JVINU_DOMAIN to get HTTPS.";
}

/**
 * At startup, before anything reads them: the master key from the data volume, and, on a
 * jvinu Home, the settings Caddy makes true. Values set in .env always win.
 */
export function applyHomeDefaults(): void {
  const file = process.env.JVINU_SECRET_FILE;
  if (!process.env.JVINU_SECRET && file) {
    try {
      process.env.JVINU_SECRET = readFileSync(file, "utf8").trim();
    } catch {
      // No file: JVINU_SECRET stays unset and the usual "set JVINU_SECRET" message shows.
    }
  }
  if (!homeMode()) return;
  const domain = homeDomain();
  // Without a domain there's no one address to give: links use the one the browser is at
  // (a LAN address, say), as on any server without JVINU_PUBLIC_URL.
  if (domain) process.env.JVINU_PUBLIC_URL ||= `https://${domain}`;
  // Only Caddy reaches jvinu here, and it replaces whatever X-Forwarded-For a client sent.
  process.env.JVINU_TRUST_PROXY ||= "1";
}

const bootstrapFile = () => path.join(dataDir(), "bootstrap.json");

export function homeBootstrapped(): boolean {
  return existsSync(bootstrapFile());
}

/**
 * The last step of the first boot: a record that the storage is ready. Written atomically
 * and only after every step before it succeeded, so a crash leaves no file and the next
 * start goes through the steps again. It holds no secrets.
 */
export function writeBootstrapRecord(record: { buckets: readonly string[] }): void {
  const file = bootstrapFile();
  const temporary = `${file}.tmp`;
  writeFileSync(temporary, `${JSON.stringify({ version: 1, completedAt: new Date().toISOString(), ...record }, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, file);
}
