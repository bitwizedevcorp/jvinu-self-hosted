/**
 * A Postgres URL made safe for a command line: the password comes out of the URL (which any
 * local user can read in the process list while pg_dump or pg_restore runs) and goes to the
 * tool through PGPASSWORD in its environment instead.
 *
 * @param {string} databaseUrl
 * @param {Record<string, string | undefined>} [env]
 */
export function pgConnection(databaseUrl, env = process.env) {
  const url = new URL(databaseUrl);
  const password = url.password ? decodeURIComponent(url.password) : url.searchParams.get("password");
  url.password = "";
  url.searchParams.delete("password");
  return { url: url.toString(), env: password ? { ...env, PGPASSWORD: password } : { ...env } };
}
