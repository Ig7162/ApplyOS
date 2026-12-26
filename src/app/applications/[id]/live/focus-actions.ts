"use server";

import { z } from "zod";
import { db } from "@/db";
import { getOwnedLiveSummary } from "@/db/application-queries";
import { loadDemo } from "@/db/demo-mode";
import { getRunReport } from "@/db/run-reports";
import { fieldFocusResultSchema, type FieldFocusResult } from "@/domain/field-focus";
import { getRedis } from "@/lib/queue-server";
import { focusResultKey } from "@/lib/redis";
import { reportKeyring } from "@/lib/report-keyring";
import { verifySession } from "@/lib/session";
import { sendRunSignal } from "@/queue/enqueue";

// Every action re-verifies the session and scopes by owner: Server Actions are public endpoints.

/** Asks the worker to scroll the live browser to one field of this run's report. */
export async function focusFieldAction(applicationId: string, label: string): Promise<{ ok: true; at: string } | { ok: false }> {
  const { userId } = await verifySession();
  const input = z.object({ id: z.string().uuid(), label: z.string().min(1).max(200) }).safeParse({ id: applicationId, label });
  if (!input.success) return { ok: false };
  const app = await getOwnedLiveSummary(db, userId, input.data.id);
  if (!app || app.status !== "AWAITING_HUMAN") return { ok: false };
  const report = await getRunReport(db, userId, app.id, reportKeyring());
  if (!report?.readable) return { ok: false };
  const { needsYou, ai, filled, autoAck, skipped } = report.view;
  // In demo mode the browser holds the masked label; the worker needs the real one.
  const demo = await loadDemo(db, userId);
  const entry = [...needsYou, ...ai, ...filled, ...autoAck, ...skipped].find((e) => e.label === input.data.label || demo.mask(e.label) === input.data.label);
  if (!entry) return { ok: false };
  const at = new Date().toISOString();
  await sendRunSignal(getRedis(), app.id, { kind: "FOCUS_FIELD", label: entry.label, attempt: app.attemptCount, actor: "USER", userId, at });
  return { ok: true, at };
}

/** The worker's answer to the request sent at `at`, or null while there is none. */
export async function getFocusResultAction(applicationId: string, at: string): Promise<FieldFocusResult | null> {
  const { userId } = await verifySession();
  const input = z.object({ id: z.string().uuid(), at: z.string().datetime() }).safeParse({ id: applicationId, at });
  if (!input.success) return null;
  if (!(await getOwnedLiveSummary(db, userId, input.data.id))) return null;
  const stored = await getRedis().get(focusResultKey(input.data.id, userId, input.data.at));
  if (!stored) return null;
  const parsed = fieldFocusResultSchema.safeParse(JSON.parse(stored));
  return parsed.success ? parsed.data : null;
}
