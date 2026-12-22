import { engineStatus } from "@/lib/server/breeze";
import { musicStatus } from "@/lib/server/music";

export const dynamic = "force-dynamic";

export async function GET() {
  const [status, music] = await Promise.all([engineStatus(), musicStatus()]);
  return Response.json({ ...status, music });
}
