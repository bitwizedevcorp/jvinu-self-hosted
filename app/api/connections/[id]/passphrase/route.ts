import { guardConnection } from "@/app/lib/server/guard";
import { handle, readJson } from "@/app/lib/server/http";
import { FREE_PASSPHRASE_MISSES, passphraseMatches, passphraseMissKey } from "@/app/lib/server/passphrase-check";
import { clearMisses, recordMiss, waitBeforeGuess } from "@/app/lib/server/rate-limit";

/**
 * Check a passphrase against an encrypted connection's key: { matches }. Nothing is
 * stored or changed. Wrong guesses back off per connection, as wrong share passwords do,
 * so the route can't be used to guess a passphrase.
 */
export async function POST(request: Request, ctx: RouteContext<"/api/connections/[id]/passphrase">) {
  const guarded = await guardConnection(request, ctx.params, { mutating: true });
  if (guarded instanceof Response) return guarded;
  try {
    const crypt = guarded.connection.crypt;
    if (!crypt) return Response.json({ error: "This connection isn't encrypted with a passphrase." }, { status: 400 });
    const body = await readJson<{ passphrase?: unknown; salt?: unknown }>(request, 8 * 1024);
    const passphrase = typeof body.passphrase === "string" ? body.passphrase : "";
    const salt = typeof body.salt === "string" ? body.salt : "";
    if (!passphrase) return Response.json({ error: "Enter the passphrase." }, { status: 400 });
    if (passphrase.length > 1024 || salt.length > 1024) return Response.json({ error: "That's too long to be the passphrase." }, { status: 400 });

    const key = passphraseMissKey(guarded.connection.id);
    const wait = waitBeforeGuess(key, FREE_PASSPHRASE_MISSES);
    if (wait > 0) {
      return Response.json(
        { error: `Too many wrong tries. Wait ${wait} second${wait === 1 ? "" : "s"} and try again.` },
        { status: 429, headers: { "retry-after": String(wait) } },
      );
    }
    const matches = await passphraseMatches(crypt.key, passphrase, salt);
    if (matches) clearMisses(key);
    else recordMiss(key);
    return Response.json({ matches });
  } catch (error) {
    return handle(error);
  }
}
