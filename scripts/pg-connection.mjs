/**
 * Running pg_dump, pg_restore and tar safely from the backup and restore scripts.
 */
import { readdirSync, statSync } from "node:fs";
import path from "node:path";

/**
 * The PATH the tools themselves run with (pg_dump's wrapper on Debian looks things up):
 * root's own folders only, never what the caller's environment says.
 */
const SYSTEM_PATH = "/usr/bin:/bin";

/** Where the tools may come from: system folders, and Debian's per-version Postgres folders. */
function toolFolders() {
  let versions = [];
  try {
    versions = readdirSync("/usr/lib/postgresql")
      .filter((name) => /^\d+$/.test(name))
      .sort((a, b) => Number(b) - Number(a))
      .map((version) => `/usr/lib/postgresql/${version}/bin`);
  } catch {
    // No Postgres folders on this machine.
  }
  return ["/usr/bin", "/bin", ...versions];
}

/** Owned by root and writable by nobody else: nothing another user could have replaced. */
function rootOnly(file, kind) {
  try {
    const info = statSync(file);
    return (kind === "dir" ? info.isDirectory() : info.isFile()) && info.uid === 0 && (info.mode & 0o022) === 0;
  } catch {
    return false;
  }
}

/**
 * The full path of a system tool (pg_dump, pg_restore, tar), so it's run by that path and
 * never found through PATH: only in root-owned folders nobody else can write to, and only a
 * root-owned file. Null when there's none.
 *
 * @param {string} name
 * @param {string[]} [folders]
 * @returns {string | null}
 */
export function systemTool(name, folders = toolFolders()) {
  for (const folder of folders) {
    const file = path.join(folder, name);
    if (rootOnly(folder, "dir") && rootOnly(file, "file") && statSync(file).mode & 0o111) return file;
  }
  return null;
}

/**
 * `env` with PATH set to the system's own folders, so a tool is found there and never in a
 * folder an inherited PATH happens to put first.
 *
 * @param {Record<string, string | undefined>} [env]
 */
export function fixedPath(env = process.env) {
  return { ...env, PATH: SYSTEM_PATH };
}

/**
 * A Postgres URL made safe for a command line: the password comes out of the URL (which any
 * local user can read in the process list while pg_dump or pg_restore runs) and goes to the
 * tool through PGPASSWORD in its environment instead, with PATH fixed as `fixedPath` does.
 *
 * @param {string} databaseUrl
 * @param {Record<string, string | undefined>} [env]
 * @returns {{ url: string, env: Record<string, string | undefined> }}
 */
export function pgConnection(databaseUrl, env = process.env) {
  const url = new URL(databaseUrl);
  const password = url.password ? decodeURIComponent(url.password) : url.searchParams.get("password");
  url.password = "";
  url.searchParams.delete("password");
  const fixed = fixedPath(env);
  return { url: url.toString(), env: password ? { ...fixed, PGPASSWORD: password } : fixed };
}
