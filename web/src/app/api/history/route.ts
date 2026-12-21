import { listHistory } from "@/lib/server/store";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const mode = url.searchParams.get("mode");
  const items = await listHistory();
  return Response.json(mode ? items.filter((i) => i.mode === mode) : items);
}
