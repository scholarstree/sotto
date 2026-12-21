import { prepareGeneration, synthesizeLong, type GenerateBody } from "@/lib/server/generate";
import { errorResponse } from "@/lib/server/http";

export const dynamic = "force-dynamic";

/**
 * Streams raw mono s16le PCM as the engine produces it. The history id is sent up front in
 * X-History-Id; the take is saved to history before the stream closes, so the client can
 * fetch /api/history/{id} as soon as it reads the end of the body.
 */
export async function POST(req: Request) {
  let prepared;
  try {
    prepared = await prepareGeneration((await req.json()) as GenerateBody);
  } catch (err) {
    return errorResponse(err);
  }
  const { id, request, record } = prepared;
  const abort = new AbortController();
  req.signal.addEventListener("abort", () => abort.abort());

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        const result = await synthesizeLong(request, abort.signal, (pcm) => controller.enqueue(pcm));
        await record(result);
        controller.close();
      } catch (err) {
        if (!abort.signal.aborted) controller.error(err);
      }
    },
    cancel() {
      abort.abort();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "audio/pcm",
      "X-Sample-Rate": "24000",
      "X-History-Id": id,
      "Cache-Control": "no-store",
    },
  });
}
