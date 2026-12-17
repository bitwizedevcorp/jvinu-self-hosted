/**
 * Running pg_dump, pg_restore and tar safely from the backup and restore scripts.
 */

/** Where those tools are installed: Debian's folders, then Homebrew's on a Mac. */
const SYSTEM_PATH = "/usr/local/bin:/usr/bin:/bin:/opt/homebrew/bin";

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
