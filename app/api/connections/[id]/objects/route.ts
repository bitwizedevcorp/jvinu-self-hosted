import { actorOf, recordActivity } from "@/app/lib/server/activity";
import { driverFor } from "@/app/lib/server/drivers";
import { guardConnection } from "@/app/lib/server/guard";
import { admitWrite, refusalResponse } from "@/app/lib/server/write-admission";
import { cleanPrefix, fail, handle, readJson } from "@/app/lib/server/http";
import { trimEndOf } from "@/app/lib/trim-end";

/** One page of a folder level; pass `token` from the previous page for the next. */
export async function GET(request: Request, ctx: RouteContext<"/api/connections/[id]/objects">) {
  const guarded = await guardConnection(request, ctx.params);
  if (guarded instanceof Response) return guarded;
  const params = new URL(request.url).searchParams;
  const prefix = cleanPrefix(params.get("prefix"));
  if (prefix === null) return fail("Invalid prefix.", 400);
  const token = params.get("token") ?? undefined;
  if (token && token.length > 4096) return fail("Invalid page token.", 400);
  try {
    return Response.json(await driverFor(guarded.connection).list(prefix, token));
  } catch (error) {
    return handle(error);
  }
}

/** { prefix, folder } → create a folder (uploads go to /upload). */
export async function POST(request: Request, ctx: RouteContext<"/api/connections/[id]/objects">) {
  const guarded = await guardConnection(request, ctx.params, { write: true });
  if (guarded instanceof Response) return guarded;
  try {
    const body = (await readJson(request, 16 * 1024)) as { prefix?: string; folder?: string };
    const prefix = cleanPrefix(body.prefix ?? "");
    const folder = trimEndOf((body.folder ?? "").trim(), "/");
    if (prefix === null) return fail("Invalid prefix.", 400);
    if (!folder || folder.includes("/") || folder === "." || folder === "..")
      return fail("Folder names can't be empty or contain “/”.", 400);
    // A folder adds nothing, but a managed connection that's full takes nothing more.
    const refused = await admitWrite({ connection: guarded.connection, kind: "folder" });
    if (refused) return refusalResponse(refused);
    // Object stores have no folders: a zero-byte object ending in "/" is the convention.
    await driverFor(guarded.connection).write(`${prefix}${folder}/`, new Uint8Array());
    await recordActivity({ connectionId: guarded.connection.id, actor: actorOf(guarded.user), action: "folder-created", target: `${prefix}${folder}/` });
    return Response.json({ created: `${prefix}${folder}/` }, { status: 201 });
  } catch (error) {
    return handle(error);
  }
}
