import { prepareGeneration, synthesizeLong, type GenerateBody } from "@/lib/server/generate";
import { errorResponse } from "@/lib/server/http";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const { request, record } = await prepareGeneration((await req.json()) as GenerateBody);
    return Response.json(await record(await synthesizeLong(request, req.signal)));
  } catch (err) {
    return errorResponse(err);
  }
}
