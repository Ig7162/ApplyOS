/** Handles one FOCUS_FIELD signal while a run waits for the user. Never fails the run, and changes nothing. */
import { and, eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import type { Logger } from "pino";
import type { Db } from "@/db/application-transitions";
import { applications } from "@/db/schema";
import { missingStatus, type FieldFocusOutcome, type FieldFocusResult } from "@/domain/field-focus";
import type { FillReportEntry } from "@/domain/fill-report";
import { FOCUS_RESULT_TTL_S, focusResultKey } from "@/lib/redis";
import type { RunSignal } from "@/queue/signals";

export async function focusFieldForUser(d: {
  db: Db;
  redis: Pick<Redis, "set">;
  userId: string;
  applicationId: string;
  attempt: number;
  request: Extract<RunSignal, { kind: "FOCUS_FIELD" }>;
  entries: readonly FillReportEntry[];
  /** Absent = this handoff has no form to look at. */
  focus?: (label: string) => Promise<FieldFocusOutcome>;
  log: Logger;
}): Promise<FieldFocusResult["status"]> {
  const { db, userId, applicationId, request } = d;
  try {
    // Another user's request gets no answer at all.
    if (request.userId !== userId) {
      d.log.warn({ outcome: "REFUSED" }, "field.focus");
      return "REFUSED";
    }
    const result = await look();
    d.log.info({ outcome: result.status }, "field.focus");
    await d.redis.set(focusResultKey(applicationId, userId, request.at), JSON.stringify(result), "EX", FOCUS_RESULT_TTL_S);
    return result.status;
  } catch (e) {
    d.log.warn({ errName: e instanceof Error ? e.name : "unknown" }, "field focus failed");
    return "NOT_FOUND";
  }

  async function look(): Promise<FieldFocusResult> {
    if (request.attempt !== d.attempt) return { status: "REFUSED" };
    const [app] = await db
      .select({ status: applications.status, attempt: applications.attemptCount })
      .from(applications)
      .where(and(eq(applications.id, applicationId), eq(applications.userId, userId)));
    if (!app || app.status !== "AWAITING_HUMAN" || app.attempt !== d.attempt) return { status: "REFUSED" };
    if (!d.entries.some((e) => e.label === request.label)) return { status: "REFUSED" };
    if (!d.focus) return { status: "NOT_FOUND" };
    const found = await d.focus(request.label);
    if (found.status === "FOUND") return found;
    return { status: missingStatus(d.entries.map((e) => e.label), found.present ?? []) };
  }
}
