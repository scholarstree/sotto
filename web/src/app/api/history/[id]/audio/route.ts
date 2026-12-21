import { promises as fs } from "node:fs";
import { historyAudioPath } from "@/lib/server/store";
import { wavResponse } from "@/lib/server/http";

export async function GET(req: Request, ctx: RouteContext<"/api/history/[id]/audio">) {
  try {
    const { id } = await ctx.params;
    const download = new URL(req.url).searchParams.has("download");
    return wavResponse(await fs.readFile(historyAudioPath(id)), `breeze-${id}.wav`, download);
  } catch {
    return new Response("Not found", { status: 404 });
  }
}
