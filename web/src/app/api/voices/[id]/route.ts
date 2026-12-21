import { deleteVoice, getVoice, saveVoice } from "@/lib/server/store";
import { errorResponse } from "@/lib/server/http";
import { VOICE_CATEGORIES, type Voice } from "@/lib/types";

export async function GET(_req: Request, ctx: RouteContext<"/api/voices/[id]">) {
  const voice = await getVoice((await ctx.params).id).catch(() => null);
  return voice ? Response.json(voice) : Response.json({ error: "Not found" }, { status: 404 });
}

export async function PATCH(req: Request, ctx: RouteContext<"/api/voices/[id]">) {
  try {
    const voice = await getVoice((await ctx.params).id);
    if (!voice) return Response.json({ error: "Not found" }, { status: 404 });
    const patch = (await req.json()) as Partial<Omit<Voice, "seed">> & { seed?: number | null };
    const next: Voice = {
      ...voice,
      name: patch.name?.trim() || voice.name,
      description: patch.description ?? voice.description,
      category: patch.category && VOICE_CATEGORIES.includes(patch.category) ? patch.category : voice.category,
      tags: Array.isArray(patch.tags) ? patch.tags.slice(0, 8) : voice.tags,
      refText: patch.refText?.trim() || voice.refText,
      // null clears; a number pins it.
      seed: patch.seed === null ? undefined : Number.isFinite(patch.seed) ? Math.floor(Number(patch.seed)) : voice.seed,
      bookmarked: typeof patch.bookmarked === "boolean" ? patch.bookmarked : voice.bookmarked,
    };
    return Response.json(await saveVoice(next));
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(_req: Request, ctx: RouteContext<"/api/voices/[id]">) {
  try {
    await deleteVoice((await ctx.params).id);
    return Response.json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
}
