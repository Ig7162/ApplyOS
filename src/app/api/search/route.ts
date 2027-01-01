import { db } from "@/db";
import { searchOwn } from "@/db/search";
import { searchTerm } from "@/domain/search";
import { getSession } from "@/lib/session";

/** The signed-in user's own applications and jobs for the search box. */
export async function GET(request: Request): Promise<Response> {
  const session = await getSession();
  if (!session) return new Response("Unauthorized", { status: 401 });
  const q = searchTerm(new URL(request.url).searchParams.get("q"));
  return Response.json(q ? await searchOwn(db, session.userId, q) : [], { headers: { "Cache-Control": "private, no-store" } });
}
