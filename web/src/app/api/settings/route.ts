import { EngineError, listEngines } from "@/lib/server/breeze";
import { errorResponse } from "@/lib/server/http";
import { getSettings, saveSettings } from "@/lib/server/store";

export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json(await getSettings());
}

export async function PUT(req: Request) {
  try {
    const body = (await req.json()) as { defaultEngine?: string };
    const engines = await listEngines();
    if (!engines.some((e) => e.id === body.defaultEngine)) throw new EngineError("Unknown engine.", 400);
    return Response.json(await saveSettings({ ...(await getSettings()), defaultEngine: body.defaultEngine }));
  } catch (err) {
    return errorResponse(err);
  }
}
