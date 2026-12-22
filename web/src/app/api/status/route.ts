import { engineStatus } from "@/lib/server/breeze";
import { mcpStatus, musicStatus } from "@/lib/server/music";

export const dynamic = "force-dynamic";

export async function GET() {
  const [status, music, mcp] = await Promise.all([engineStatus(), musicStatus(), mcpStatus()]);
  return Response.json({ ...status, music, mcp });
}
