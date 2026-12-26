/**
 * Writes one attempt's timeline (domain/run-timeline.ts) and publishes each step live. Fire and forget: nothing here
 * throws or makes the run wait, and failures are logged by error name only. Never give it a value.
 */
import type { Logger } from "pino";
import type { Db } from "@/db/application-transitions";
import { insertRunSteps, type NewRunStep } from "@/db/run-timeline";
import {
  MAX_SNAPSHOTS_PER_ATTEMPT,
  MAX_STEPS_PER_ATTEMPT,
  RUN_END_KINDS,
  runStepsChannel,
  sanitizeStepLabel,
  stepForEntry,
  tallyEntries,
  WAIT_END_KINDS,
  type RunStepEvent,
  type StepCounts,
  type StepKind,
} from "@/domain/run-timeline";
import type { FillReportEntry } from "@/domain/fill-report";
import { newRunSnapshotKey, type ObjectStorage } from "@/lib/storage";
import { withTimeout } from "../abort";
import type { PageLike } from "../automation/types";

const BATCH_SIZE = 25;
const BATCH_MS = 500;
/** Slots kept for waiting/ending steps, so a form with hundreds of fields cannot crowd out how the run ended. */
const RESERVED_STEPS = 20;
const SNAPSHOT_TIMEOUT_MS = 5000;
const SNAPSHOT_MAX_BYTES = 600 * 1024;
const CLOSE_TIMEOUT_MS = 3000;

export interface StepExtra {
  label?: string;
  counts?: StepCounts;
  acted?: boolean;
  snapshotKey?: string | null;
}

export function createRunRecorder(o: {
  db: Db;
  userId: string;
  applicationId: string;
  attempt: number;
  log: Logger;
  publish?: (channel: string, message: string) => unknown;
  /** Absent = no screenshots. */
  snapshots?: ObjectStorage;
  /** Personal strings (name, email) to strip from labels. */
  redact?: () => readonly string[];
  now?: () => Date;
}) {
  const now = o.now ?? (() => new Date());
  const seen: FillReportEntry[] = [];
  let pending: NewRunStep[] = [];
  let seq = 0;
  let shots = 0;
  let timer: NodeJS.Timeout | undefined;
  let writing: Promise<void> = Promise.resolve();
  const warn = (what: string) => (e: unknown) => o.log.warn({ errName: e instanceof Error ? e.name : "unknown" }, what);

  const flush = (): Promise<void> => {
    clearTimeout(timer);
    timer = undefined;
    const rows = pending;
    pending = [];
    if (rows.length > 0) {
      writing = writing.then(() => insertRunSteps(o.db, rows)).catch(async (e: unknown) => {
        warn("could not save run steps")(e);
        // A screenshot with no row could never be found again, so it goes now.
        for (const r of rows) if (r.snapshotKey) await o.snapshots?.delete(r.snapshotKey).catch(warn("could not delete a snapshot"));
      });
    }
    return writing;
  };

  const step = (kind: StepKind, extra: StepExtra = {}): void => {
    try {
      const lifecycle = kind === "WAITING_FOR_YOU" || kind === "RESUME_UPLOADED" || WAIT_END_KINDS.has(kind);
      if (seq >= MAX_STEPS_PER_ATTEMPT - (lifecycle ? 0 : RESERVED_STEPS)) return;
      seq += 1;
      const at = now();
      const label = extra.label === undefined ? undefined : sanitizeStepLabel(extra.label, o.redact?.() ?? []);
      pending.push({
        userId: o.userId, applicationId: o.applicationId, attempt: o.attempt, seq, at, kind,
        label: label ?? null, counts: extra.counts ?? null, acted: extra.acted ?? null, snapshotKey: extra.snapshotKey ?? null,
      });
      const event: RunStepEvent = {
        v: 1, applicationId: o.applicationId, attempt: o.attempt, seq, at: at.toISOString(), kind,
        ...(label ? { label } : {}),
        ...(extra.counts ? { counts: extra.counts } : {}),
      };
      void Promise.resolve(o.publish?.(runStepsChannel(o.applicationId), JSON.stringify(event))).catch(warn("could not publish a run step"));
      if (pending.length >= BATCH_SIZE || lifecycle || RUN_END_KINDS.has(kind)) void flush();
      else timer ??= setTimeout(() => void flush(), BATCH_MS);
    } catch (e) {
      warn("could not record a run step")(e);
    }
  };

  return {
    step,
    /** One field the filler reported. Only its label, kind, outcome and source are read. */
    field(entry: FillReportEntry): void {
      // A doubt added to an answer already noted (eyes/) is not another step.
      const same = entry.flag === "check" ? seen.findIndex((e) => !e.flag && e.label === entry.label && e.kind === entry.kind && e.outcome === entry.outcome) : -1;
      if (same >= 0) {
        seen[same] = entry;
        return;
      }
      if (seen.length >= MAX_STEPS_PER_ATTEMPT) return;
      seen.push(entry);
      const next = stepForEntry(entry);
      if (next) step(next.kind, { label: next.label, counts: tallyEntries(seen) });
    },
    /** A small picture of what is on screen, for the next step. Null when off, over the cap or it did not work. */
    async snapshot(page: PageLike): Promise<string | null> {
      if (!o.snapshots || !page.screenshot || shots >= MAX_SNAPSHOTS_PER_ATTEMPT) return null;
      shots += 1;
      try {
        const data = await withTimeout(page.screenshot({ type: "jpeg", quality: 40, fullPage: false }), SNAPSHOT_TIMEOUT_MS, "run snapshot");
        if (data.byteLength > SNAPSHOT_MAX_BYTES) return null;
        const key = newRunSnapshotKey(o.userId, o.applicationId, o.attempt, shots);
        await o.snapshots.put(key, data);
        return key;
      } catch (e) {
        warn("could not take a run snapshot")(e);
        return null;
      }
    },
    /** Writes what is left; gives up waiting (not writing) after a few seconds. */
    close: (): Promise<void> => withTimeout(flush(), CLOSE_TIMEOUT_MS, "run steps flush").catch(warn("run steps still being written")),
  };
}
