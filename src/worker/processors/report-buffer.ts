import type { Logger } from "pino";
import type { Db } from "@/db/application-transitions";
import { saveLearnedAnswers } from "@/db/learned-answers";
import { saveRunReport } from "@/db/run-reports";
import { applyRecheck, openToUser, type RecheckField } from "@/domain/fill-recheck";
import { REPORT_MAX_ENTRIES, type FillReportEntry } from "@/domain/fill-report";
import { withFixOptions } from "@/domain/inline-fix";
import type { CandidateAnswers } from "@/domain/candidate-answers";
import { degreeQuestion } from "@/domain/degree-choice";
import { unfinishedNote } from "@/domain/form-field-mapping";
import { isSecurityCodeLabel } from "@/domain/security-code";
import { collectLearned, type CapturedAnswer } from "@/domain/learned-answers";
import { loadEeoKeyring, type EeoKeyring } from "@/lib/eeo-crypto";

/** Holds one run's review entries and writes them out. A failed write is logged (name only) and never fails the run. */
export function createReportBuffer(o: {
  db: Db;
  userId: string;
  applicationId: string;
  attempt: number;
  log: Logger;
  keyring?: () => EeoKeyring | null;
  /** The question bank: told what was seen on each write. Must not throw or be awaited. */
  seen?: (entries: readonly FillReportEntry[]) => void;
}) {
  const entries: FillReportEntry[] = [];
  /** What the user has typed into fields left to them, as of the latest read. */
  const captured = new Map<string, CapturedAnswer>();
  let savedDegree: string | undefined;
  let answers: CandidateAnswers | undefined;
  /** A degree list the saved level cannot settle says why it was left to the user (domain/degree-choice.ts). */
  const explain = (): boolean => {
    let changed = false;
    for (const [i, e] of entries.entries()) {
      if (!openToUser(e)) continue;
      const note = degreeQuestion(e.label, savedDegree, e.options) ?? (answers ? unfinishedNote(e.label, answers, new Date()) : null);
      if (!note || e.note === note) continue;
      entries[i] = { ...e, note };
      changed = true;
    }
    return changed;
  };
  const errName = (e: unknown) => (e instanceof Error ? e.name : "unknown");

  const readKeyring = (): EeoKeyring | null => {
    try {
      return (o.keyring ?? loadEeoKeyring)();
    } catch (e) {
      o.log.warn({ errName: errName(e) }, "report key is unusable; saving the report without values");
      return null;
    }
  };

  return {
    /** A copy of what the run has reported so far (for the auto-submit gate). */
    entries: (): FillReportEntry[] => [...entries],
    /** The degree the profile holds, so a choice between two of its level can be put to the user. */
    saved(profile: CandidateAnswers): void {
      answers = profile;
      savedDegree = profile.degree;
    },
    add(entry: FillReportEntry): void {
      // The emailed security code is never a question of ours (domain/security-code.ts).
      if (isSecurityCodeLabel(entry.label)) return;
      // A later look at the same question wins: the user filled one that was left to them (a page revisited), or an
      // answer that had gone in turned out not to have stayed (the self-check).
      const stale =
        entry.source === "you" ? openToUser : entry.outcome === "FAILED" ? (e: FillReportEntry) => e.outcome === "FILLED" || e.outcome === "AI_FILLED" || e.outcome === "AI_DRAFT" : null;
      let at = stale ? entries.findIndex((e) => e.label === entry.label && e.kind === entry.kind && stale(e)) : -1;
      // The same answer, now with a doubt on it (eyes/): it takes the place of the one without.
      if (at < 0 && entry.flag === "check") at = entries.findIndex((e) => !e.flag && e.label === entry.label && e.kind === entry.kind && e.outcome === entry.outcome);
      if (at >= 0) entries.splice(at, 1);
      if (entries.length < REPORT_MAX_ENTRIES) entries.push(entry);
      explain();
    },
    /** Drops the entries `drop` matches, then adds `entry`. */
    replace(drop: (e: FillReportEntry) => boolean, entry: FillReportEntry): void {
      const kept = entries.filter((e) => !drop(e)).slice(0, REPORT_MAX_ENTRIES - 1);
      entries.splice(0, entries.length, ...kept, entry);
    },
    /** Folds in what the form holds now. True when an entry changed (and needs flushing). */
    recheck(fields: readonly RecheckField[]): boolean {
      const result = applyRecheck(entries, fields);
      if (result.changed) entries.splice(0, entries.length, ...result.entries);
      collectLearned(captured, new Set(entries.filter(openToUser).map((e) => e.label)), fields);
      return result.changed;
    },
    /** Records the choices of fields left to the user, for the panel's inline fixes. */
    options(fields: readonly RecheckField[]): boolean {
      const result = withFixOptions(entries, fields);
      if (result.changed) entries.splice(0, entries.length, ...result.entries);
      return explain() || result.changed;
    },
    /** Saves the user's own answers for next time. Called when a human wait ends with "resume" or a resolved page. */
    async learn(): Promise<void> {
      if (captured.size === 0) return;
      try {
        await saveLearnedAnswers(o.db, o.userId, o.applicationId, [...captured.values()]);
      } catch (e) {
        o.log.warn({ errName: errName(e) }, "could not save learned answers");
      }
    },
    /** Writes everything so far (idempotent upsert). */
    async flush(): Promise<void> {
      if (entries.length === 0) return;
      try {
        o.seen?.(entries);
      } catch (e) {
        o.log.warn({ errName: errName(e) }, "could not note the questions");
      }
      try {
        await saveRunReport(o.db, { userId: o.userId, applicationId: o.applicationId, attempt: o.attempt, entries }, readKeyring());
      } catch (e) {
        // Never the error itself: a database error can quote the query parameters.
        o.log.warn({ errName: errName(e) }, "could not save the run report");
      }
    },
  };
}
