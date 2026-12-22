import { errorResponse } from "@/lib/server/http";
import { generateMusic, type MusicBody } from "@/lib/server/music";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    return Response.json(await generateMusic((await req.json()) as MusicBody, req.signal));
  } catch (err) {
    return errorResponse(err);
  }
}
