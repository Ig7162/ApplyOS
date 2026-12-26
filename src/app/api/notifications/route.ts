import { db } from "@/db";
import { loadDemo } from "@/db/demo-mode";
import { listNotifications } from "@/db/feed";
import { getSession } from "@/lib/session";

/** The signed-in user's alerts, polled by the bell. */
export async function GET() {
  const session = await getSession();
  if (!session) return new Response("Unauthorized", { status: 401 });
  return Response.json((await loadDemo(db, session.userId)).mask(await listNotifications(db, session.userId)), { headers: { "Cache-Control": "private, no-store" } });
}
