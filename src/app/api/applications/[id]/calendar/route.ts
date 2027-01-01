import { z } from "zod";
import { db } from "@/db";
import { getOwnedLiveSummary } from "@/db/application-queries";
import { loadDemo } from "@/db/demo-mode";
import { listOutcomes } from "@/db/outcomes";
import { calendarFile, type CalendarEvent } from "@/domain/ics";
import { verifySession } from "@/lib/session";

/** One of the caller's own recorded dates as a calendar file. Only the company and role go in it. */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { userId } = await verifySession();
  const id = z.string().uuid().safeParse((await ctx.params).id);
  const kind = z.enum(["interview", "offer"]).safeParse(new URL(req.url).searchParams.get("event"));
  const missing = new Response("Not found", { status: 404 });
  if (!id.success || !kind.success) return missing;
  const app = await getOwnedLiveSummary(db, userId, id.data);
  // The file leaves the app, so demo mode hands out none.
  if (!app || (await loadDemo(db, userId)).on) return missing;

  const list = (await listOutcomes(db, userId, [app.id])).get(app.id) ?? [];
  const uid = `${app.id}-${kind.data}`;
  const start = list.find((o) => o.interviewAt)?.interviewAt;
  const day = list.find((o) => o.offerDeadline)?.offerDeadline;
  let event: CalendarEvent;
  if (kind.data === "interview" && start) event = { uid, start, title: `Interview: ${app.company} (${app.role})` };
  else if (kind.data === "offer" && day) event = { uid, day, title: `Offer deadline: ${app.company}` };
  else return missing;

  return new Response(calendarFile(event), {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": `attachment; filename="${kind.data}.ics"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
