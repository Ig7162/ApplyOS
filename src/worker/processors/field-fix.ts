/** Handles one FILL_FIELD signal while a run waits for the user. Never fails the run, never logs a value. */
import { and, eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import type { Logger } from "pino";
import type { Db } from "@/db/application-transitions";
import { saveLearnedAnswers } from "@/db/learned-answers";
import { applications } from "@/db/schema";
import { reportEntry, type FillReportEntry, type FixMark } from "@/domain/fill-report";
import { answerFix, checkFixValues, isAnswered } from "@/domain/inline-fix";
import { learnedKindSchema } from "@/domain/learned-answers";
import { normalizeLabel } from "@/domain/form-field-mapping";
import { controlInputRecent } from "@/lib/redis";
import type { RunSignal } from "@/queue/signals";
import type { FieldFixRequest } from "../automation/types";
import type { createReportBuffer } from "./report-buffer";

export async function fillFieldForUser(d: {
  db: Db;
  redis: Pick<Redis, "get">;
  userId: string;
  applicationId: string;
  attempt: number;
  request: Extract<RunSignal, { kind: "FILL_FIELD" }>;
  /** Absent = this handoff cannot be filled into. */
  fill?: (request: FieldFixRequest) => Promise<boolean>;
  report: ReturnType<typeof createReportBuffer>;
  signal: AbortSignal;
  log: Logger;
}): Promise<"FILLED" | "FAILED" | "BUSY" | "REFUSED"> {
  const { db, userId, applicationId, request, report } = d;
  const errName = (e: unknown) => (e instanceof Error ? e.name : "unknown");
  const refuse = () => {
    d.log.warn({ outcome: "REFUSED" }, "field.fix");
    return "REFUSED" as const;
  };
  try {
    if (request.userId !== userId || request.attempt !== d.attempt) return refuse();
    const [app] = await db
      .select({ status: applications.status, attempt: applications.attemptCount })
      .from(applications)
      .where(and(eq(applications.id, applicationId), eq(applications.userId, userId)));
    if (!app || app.status !== "AWAITING_HUMAN" || app.attempt !== d.attempt) return refuse();

    // Only a field in this attempt's report that is left to the user or holds an answer, of a kind allowed here.
    const entries = report.entries();
    const entry = entries.find((e) => e.label === request.label);
    const fix = entry && entry.kind === request.fieldKind ? answerFix(entry, entries) : null;
    const values = fix ? checkFixValues(fix, request.values) : null;
    if (!entry || !fix || !values) return refuse();

    const record = async (next: Parameters<typeof reportEntry>[0]) => {
      report.replace((e: FillReportEntry) => e.label === entry.label, reportEntry(next));
      await report.flush();
    };
    const mark = (state: FixMark["state"]): FixMark => ({ state, at: request.at });
    const base = { label: entry.label, kind: entry.kind, required: entry.required, options: entry.options };
    const change = isAnswered(entry);

    if (await controlInputRecent(d.redis, applicationId)) {
      await record({ ...base, outcome: entry.outcome, source: entry.source, value: entry.value, fix: mark("BUSY") });
      d.log.info({ outcome: "BUSY" }, "field.fix");
      return "BUSY";
    }
    const filled = d.fill ? await d.fill({ label: entry.label, kind: entry.kind, values, ...(change ? { replace: true } : {}) }) : false;
    // The run ended while we worked: its record stands.
    if (d.signal.aborted) return "FAILED";
    d.log.info({ outcome: filled ? "FILLED" : "FAILED" }, "field.fix");
    if (!filled) {
      // A failed change keeps the field answered, but what it holds now is unknown, so no value is shown.
      await record(change ? { ...base, outcome: entry.outcome, source: entry.source, fix: mark("FAILED") } : { ...base, outcome: "FAILED", source: "none", fix: mark("FAILED") });
      return "FAILED";
    }
    await record({ ...base, outcome: "FILLED", source: "you", value: values, fix: mark("FILLED") });
    const kind = learnedKindSchema.safeParse(entry.kind);
    if (kind.success) {
      // The learned-answer rules are applied again inside.
      await saveLearnedAnswers(db, userId, applicationId, [
        { label: entry.label, labelKey: normalizeLabel(entry.label), kind: kind.data, values, ...(entry.options ? { optionsSeen: entry.options } : {}) },
      ]).catch((e: unknown) => d.log.warn({ errName: errName(e) }, "could not save learned answers"));
    }
    return "FILLED";
  } catch (e) {
    // Never the error itself: a database error can quote the query parameters.
    d.log.warn({ errName: errName(e) }, "field fix failed");
    return "FAILED";
  }
}
