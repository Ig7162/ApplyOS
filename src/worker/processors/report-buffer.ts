import type { Logger } from "pino";
import type { Db } from "@/db/application-transitions";
import { saveRunReport } from "@/db/run-reports";
import { applyRecheck, type RecheckField } from "@/domain/fill-recheck";
import { REPORT_MAX_ENTRIES, type FillReportEntry } from "@/domain/fill-report";
import { loadEeoKeyring, type EeoKeyring } from "@/lib/eeo-crypto";

/** Holds one run's review entries and writes them out. A failed write is logged (name only) and never fails the run. */
export function createReportBuffer(o: {
  db: Db;
  userId: string;
  applicationId: string;
  attempt: number;
  log: Logger;
  keyring?: () => EeoKeyring | null;
}) {
  const entries: FillReportEntry[] = [];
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
    add(entry: FillReportEntry): void {
      if (entries.length < REPORT_MAX_ENTRIES) entries.push(entry);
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
      return result.changed;
    },
    /** Writes everything so far (idempotent upsert). */
    async flush(): Promise<void> {
      if (entries.length === 0) return;
      try {
        await saveRunReport(o.db, { userId: o.userId, applicationId: o.applicationId, attempt: o.attempt, entries }, readKeyring());
      } catch (e) {
        // Never the error itself: a database error can quote the query parameters.
        o.log.warn({ errName: errName(e) }, "could not save the run report");
      }
    },
  };
}
