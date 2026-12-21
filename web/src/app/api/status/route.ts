import { engineStatus } from "@/lib/server/breeze";

export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json(await engineStatus());
}
