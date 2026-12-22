import { errorResponse } from "@/lib/server/http";
import { mixTake, type MixBody } from "@/lib/server/music";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    return Response.json(await mixTake((await req.json()) as MixBody));
  } catch (err) {
    return errorResponse(err);
  }
}
