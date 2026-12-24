"use server";

import { randomUUID } from "node:crypto";
import { z } from "zod";
import { db } from "@/db";
import { loadDemo } from "@/db/demo-mode";
import { getDiagnosticsFacts } from "@/db/diagnostics-queries";
import { getRunReport } from "@/db/run-reports";
import { buildDiagnosticsBundle } from "@/lib/diagnostics-bundle";
import {
  OPS_REQUESTS_KEY,
  opsLogsReplyKey,
  opsLogsReplySchema,
  parseStored,
  WORKER_STATUS_KEY,
  workerStatusSchema,
  type OpsRequest,
} from "@/lib/ops-protocol";
import { getRedis } from "@/lib/queue-server";
import { reportKeyring } from "@/lib/report-keyring";
import { verifySession } from "@/lib/session";

/** Asks the ops service for this application's worker log lines. `logLines` is null when there are none to show. */
async function workerLogLines(applicationId: string): Promise<{ logLines: string[] | null; logError?: string }> {
  const redis = getRedis();
  const requestId = randomUUID();
  const request: OpsRequest = { type: "logs", applicationId, requestId, at: Date.now() };
  await redis.lpush(OPS_REQUESTS_KEY, JSON.stringify(request));
  await redis.expire(OPS_REQUESTS_KEY, 120);
  // Polled, not BLPOP: the web app shares one Redis connection.
  for (let i = 0; i < 40; i++) {
    const reply = parseStored(opsLogsReplySchema, await redis.get(opsLogsReplyKey(requestId)));
    if (reply) return reply.error ? { logLines: null, logError: reply.error } : { logLines: reply.lines };
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return { logLines: null };
}

export async function getDiagnosticsAction(applicationId: string): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const { userId } = await verifySession();
  const parsed = z.string().uuid().safeParse(applicationId);
  if (!parsed.success) return { ok: false, error: "Invalid request." };
  // Ownership is settled before anything else is read or requested.
  const facts = await getDiagnosticsFacts(db, userId, parsed.data);
  if (!facts) return { ok: false, error: "Not found." };
  const report = await getRunReport(db, userId, parsed.data, reportKeyring());
  const view = report?.readable ? report.view : null;
  const worker = parseStored(workerStatusSchema, await getRedis().get(WORKER_STATUS_KEY));
  const text = buildDiagnosticsBundle({
    applicationId: parsed.data,
    generatedAt: new Date(),
    build: worker?.build ?? "unknown",
    ...facts,
    counts: report ? (report.readable ? report.view.counts : report.counts) : null,
    // Labels and outcomes only: values never enter the bundle.
    fields: view
      ? [...view.needsYou, ...view.ai, ...view.filled, ...view.autoAck, ...view.skipped].map((e) => ({ label: e.label, outcome: e.outcome, required: e.required }))
      : [],
    ...(await workerLogLines(parsed.data)),
  });
  return { ok: true, text: (await loadDemo(db, userId)).mask(text) };
}
