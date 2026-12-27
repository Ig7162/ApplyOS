import { z } from "zod";
import { db } from "@/db";
import { getOwnedLiveSummary } from "@/db/application-queries";
import { loadDemo } from "@/db/demo-mode";
import { getRunTimeline } from "@/db/run-timeline";
import type { RunStepEvent } from "@/domain/run-timeline";
import { env } from "@/lib/env";
import { createRedis } from "@/lib/redis";
import { runStepStream } from "@/lib/run-step-stream";
import { verifySession } from "@/lib/session";

/** Live steps of the caller's own run, as server-sent events. Labels and counts only: a step never holds a value. */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { userId } = await verifySession();
  const parsed = z.string().uuid().safeParse((await ctx.params).id);
  // Ownership is checked BEFORE subscribing: the channel itself has no access control.
  const app = parsed.success ? await getOwnedLiveSummary(db, userId, parsed.data) : null;
  if (!app) return new Response("Not found", { status: 404 });

  const backlog = async (): Promise<RunStepEvent[]> => {
    const timeline = await getRunTimeline(db, userId, app.id);
    if (!timeline) return [];
    return timeline.steps.map((s) => ({
      v: 1,
      applicationId: app.id,
      attempt: timeline.attempt,
      seq: s.seq,
      at: s.at.toISOString(),
      kind: s.kind,
      ...(s.label === null ? {} : { label: s.label }),
      ...(s.counts === null ? {} : { counts: s.counts }),
    }));
  };
  const { masker } = await loadDemo(db, userId);
  const view = (e: RunStepEvent): RunStepEvent => (masker && e.label !== undefined ? { ...e, label: masker.text(e.label) } : e);
  const stream = runStepStream({ applicationId: app.id, subscriber: createRedis(env.REDIS_URL), backlog, signal: req.signal, view });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      // no-transform: compression would hold events back.
      "Cache-Control": "private, no-store, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
