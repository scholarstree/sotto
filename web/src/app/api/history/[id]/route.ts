import { deleteHistory, getHistory } from "@/lib/server/store";
import { errorResponse } from "@/lib/server/http";

export async function GET(_req: Request, ctx: RouteContext<"/api/history/[id]">) {
  const item = await getHistory((await ctx.params).id).catch(() => null);
  return item ? Response.json(item) : Response.json({ error: "Not found" }, { status: 404 });
}

export async function DELETE(_req: Request, ctx: RouteContext<"/api/history/[id]">) {
  try {
    await deleteHistory((await ctx.params).id);
    return Response.json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
}
