import "server-only";
import { EngineError } from "./breeze";

export function errorResponse(err: unknown) {
  const status = err instanceof EngineError ? err.status : 500;
  const message = err instanceof Error ? err.message : "Unexpected error";
  console.error("[api]", message);
  return Response.json({ error: message }, { status });
}

export function wavResponse(buf: Buffer, filename: string, download = false) {
  return new Response(new Uint8Array(buf), {
    headers: {
      "Content-Type": "audio/wav",
      "Content-Length": String(buf.length),
      "Cache-Control": "private, max-age=31536000, immutable",
      "Content-Disposition": `${download ? "attachment" : "inline"}; filename="${filename}"`,
    },
  });
}
