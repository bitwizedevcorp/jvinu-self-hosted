import { cookies } from "next/headers";
import { StorageUserError } from "@/app/lib/server/drivers/types";
import { handle, readForm } from "@/app/lib/server/http";
import { SHARE_COOKIE, type Refusal } from "@/app/lib/server/share-access";
import { redeemLink } from "@/app/lib/server/share-redeem";
import { attachmentResponse } from "@/app/lib/server/share-serve";
import { zipResponse } from "@/app/lib/server/zip-plan";

/**
 * A shared file's bytes, or a shared folder as one zip. The recipient's page posts here (with the password, if the link
 * has one); scripts can GET it: curl -L https://…/s/<token>/download. Each answer counts
 * as one download, a single file from a shared folder (path=day 1/a.jpg) included — a short redirect to the provider's own signed link, or the bytes
 * streamed through this app (always, for a folder's zip).
 */

export async function GET(request: Request, ctx: RouteContext<"/s/[token]/download">) {
  return download(request, (await ctx.params).token, null, new URL(request.url).searchParams.get("path") ?? "");
}

export async function POST(request: Request, ctx: RouteContext<"/s/[token]/download">) {
  // Anyone can post here: the form is read only up to a small limit.
  let form: FormData | null = null;
  try {
    form = await readForm(request);
  } catch (error) {
    if (error instanceof StorageUserError && error.status === 413) return Response.json({ error: error.message }, { status: 413 });
  }
  const password = form?.get("password");
  const path = form?.get("path");
  return download(request, (await ctx.params).token, typeof password === "string" ? password : "", typeof path === "string" ? path : "");
}

/** Link checkers and previews ask with HEAD: answering it must not use up a download. */
export function HEAD() {
  return new Response(null, { status: 405, headers: { allow: "GET, POST" } });
}

async function download(request: Request, token: string, password: string | null, path: string): Promise<Response> {
  // The page's form wants to land back on the page with a message; scripts want a status.
  const fromPage = request.method === "POST" && (request.headers.get("accept") ?? "").includes("text/html");
  const refuse = (why: Refusal) => {
    const headers = new Headers({ "cache-control": "no-store" });
    if (why.retryAfter) headers.set("retry-after", String(why.retryAfter));
    if (!fromPage) return Response.json({ error: why.message }, { status: why.status, headers });
    const query = new URLSearchParams({ e: why.code });
    if (why.retryAfter) query.set("wait", String(why.retryAfter));
    // Back to the folder the file was listed in.
    const folder = path.slice(0, path.lastIndexOf("/") + 1);
    if (folder) query.set("path", folder);
    headers.set("location", `/s/${encodeURIComponent(token)}?${query}`);
    return new Response(null, { status: 303, headers });
  };

  try {
    const redeemed = await redeemLink(token, password, request.headers, { path, unlock: (await cookies()).get(SHARE_COOKIE)?.value });
    if ("refused" in redeemed) return refuse(redeemed.refused);
    const { name, delivery } = redeemed;
    if (delivery.kind === "redirect") {
      return new Response(null, {
        status: request.method === "POST" ? 303 : 302,
        headers: { location: delivery.url, "cache-control": "no-store", "referrer-policy": "no-referrer" },
      });
    }
    if (delivery.kind === "zip") return zipResponse(delivery.plan, delivery.driver);
    return attachmentResponse(delivery.object, name);
  } catch (error) {
    return handle(error);
  }
}
