import { normalizeToWav, transcribe } from "@/lib/server/audio";
import { errorResponse } from "@/lib/server/http";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const form = await req.formData();
    const file = form.get("audio");
    if (!(file instanceof Blob)) return Response.json({ error: "audio file is required" }, { status: 400 });
    const wav = await normalizeToWav(Buffer.from(await file.arrayBuffer()));
    return Response.json(await transcribe(wav));
  } catch (err) {
    return errorResponse(err);
  }
}
