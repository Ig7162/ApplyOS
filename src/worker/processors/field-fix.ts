/** Handles one FILL_FIELD signal while a run waits for the user. Never fails the run, never logs a value. */
import { and, eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import type { Logger } from "pino";
import type { Db } from "@/db/application-transitions";
import { refreshCorrection } from "@/db/corrections";
import { saveLearnedAnswers } from "@/db/learned-answers";
import { applications } from "@/db/schema";
import { reportEntry, type FillReportEntry, type FixMark } from "@/domain/fill-report";
import { CONSENT_VALUE, consentTick } from "@/domain/ask-flow";
import { answerFix, checkFixValues, isAnswered } from "@/domain/inline-fix";
import { learnedKindSchema } from "@/domain/learned-answers";
import { normalizeLabel } from "@/domain/form-field-mapping";
import type { EeoKeyring } from "@/lib/eeo-crypto";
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
  /** For keeping a correction of this question up to date. */
  keyring?: EeoKeyring | null | undefined;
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
    // A lone consent box has its own, narrower rule (ask-flow.ts); everything else is an inline fix.
    const consent = entry && entry.kind === "checkbox" && request.fieldKind === "checkbox" ? consentTick(entry, entries) : null;
    const fix = entry && entry.kind === request.fieldKind && !consent ? answerFix(entry, entries) : null;
    const values = consent
      ? request.values.length === 1 && request.values[0] === CONSENT_VALUE ? [CONSENT_VALUE] : null
      : fix ? checkFixValues(fix, request.values) : null;
    if (!entry || (!fix && !consent) || !values) return refuse();

    const record = async (next: Parameters<typeof reportEntry>[0]) => {
      report.replace((e: FillReportEntry) => e.label === entry.label, reportEntry(next));
      await report.flush();
    };
    const mark = (state: FixMark["state"]): FixMark => ({ state, at: request.at });
    // The whole wording, so a cut label keeps it through the rewrite.
    const base = { label: entry.wording ?? entry.label, kind: entry.kind, required: entry.required, options: entry.options };
    const change = isAnswered(entry);

    if (await controlInputRecent(d.redis, applicationId)) {
      await record({ ...base, outcome: entry.outcome, source: entry.source, value: entry.value, fix: mark("BUSY") });
      d.log.info({ outcome: "BUSY" }, "field.fix");
      return "BUSY";
    }
    const filled = d.fill
      ? await d.fill({ label: entry.label, kind: entry.kind, values, ...(change ? { replace: true } : {}), ...(consent ? { consent: consent.wording } : {}) })
      : false;
    // The run ended while we worked: its record stands.
    if (d.signal.aborted) return "FAILED";
    d.log.info({ outcome: filled ? "FILLED" : "FAILED" }, "field.fix");
    if (!filled) {
      // A failed change keeps the field answered, but what it holds now is unknown, so no value is shown.
      await record(change ? { ...base, outcome: entry.outcome, source: entry.source, fix: mark("FAILED") } : { ...base, outcome: "FAILED", source: "none", fix: mark("FAILED") });
      return "FAILED";
    }
    await record({ ...base, outcome: "FILLED", source: "you", value: values, fix: mark("FILLED") });
    if (!consent) {
      await refreshCorrection(db, userId, { label: entry.label, kind: entry.kind, options: entry.options, values }, d.keyring ?? null)
        .catch((e: unknown) => d.log.warn({ errName: errName(e) }, "could not update the correction"));
    }
    // A consent is for this one form: never learned.
    const kind = learnedKindSchema.safeParse(entry.kind);
    if (kind.success && !consent) {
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
