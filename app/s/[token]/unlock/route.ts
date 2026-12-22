import { isHttps } from "@/app/lib/server/auth";
import { StorageUserError } from "@/app/lib/server/drivers/types";
import { handle, readForm } from "@/app/lib/server/http";
import { SHARE_COOKIE, UNLOCK_SECONDS } from "@/app/lib/server/share-access";
import { unlockLink } from "@/app/lib/server/share-redeem";

/**
 * A shared folder's password, given once: the right one sets a signed cookie for this link
 * alone, so the visitor can look through the folder without typing it for every file.
 */
export async function POST(request: Request, ctx: RouteContext<"/s/[token]/unlock">) {
  try {
    const { token } = await ctx.params;
    let form: FormData | null = null;
    try {
      form = await readForm(request);
    } catch (error) {
      if (error instanceof StorageUserError) throw error;
    }
    const password = form?.get("password");
    const path = form?.get("path");
    const answer = await unlockLink(token, typeof password === "string" ? password : "", request.headers);

    const page = `/s/${encodeURIComponent(token)}`;
    const query = new URLSearchParams();
    if (typeof path === "string" && path) query.set("path", path);
    const headers = new Headers({ "cache-control": "no-store" });
    if ("refused" in answer) {
      query.set("e", answer.refused.code);
      if (answer.refused.retryAfter) query.set("wait", String(answer.refused.retryAfter));
    } else {
      headers.set(
        "set-cookie",
        `${SHARE_COOKIE}=${answer.unlock}; Path=${page}; Max-Age=${UNLOCK_SECONDS}; HttpOnly; SameSite=Lax${isHttps(request) ? "; Secure" : ""}`,
      );
    }
    headers.set("location", query.size ? `${page}?${query}` : page);
    return new Response(null, { status: 303, headers });
  } catch (error) {
    return handle(error);
  }
}
