import type { Logger } from "pino";
import type { Db } from "@/db/application-transitions";
import { loadLinkedIntents, recordQuestions, type BankWrite } from "@/db/question-bank";
import { normalizeLabel } from "@/domain/form-field-mapping";
import type { FillReportEntry } from "@/domain/fill-report";
import { bankQuestion, siteOf } from "@/domain/question-bank";
import { catalogIdFor } from "@/domain/setup-catalog";
import type { SetupFacts } from "@/db/types";
import type { IntentMemory } from "../ai/session";

/**
 * Feeds one run's questions to the bank, and hands the classifier the wordings linked before. Fire and forget: a failure
 * is logged by name and never touches the run. No values ever reach it.
 */
export function createQuestionRecorder(o: {
  db: Db;
  userId: string;
  jobUrl: string;
  log: Logger;
  personal: () => readonly string[];
}) {
  const written = new Map<string, string>();
  let linked = new Map<string, string>();
  const found = new Map<string, string>();
  let known: { facts: SetupFacts; certificationNames: string[] } | undefined;
  let queue: Promise<void> = Promise.resolve();
  const warn = (e: unknown) => o.log.warn({ errName: e instanceof Error ? e.name : "unknown" }, "could not update the question bank");

  const intents: IntentMemory = {
    get: (label) => linked.get(normalizeLabel(label)),
    record: (label, intent) => void found.set(normalizeLabel(label), intent),
  };

  return {
    intents,
    async load(facts?: { facts: SetupFacts; certificationNames: string[] }): Promise<void> {
      known = facts;
      linked = await loadLinkedIntents(o.db, o.userId).catch((e: unknown) => {
        warn(e);
        return new Map<string, string>();
      });
    },
    seen(entries: readonly FillReportEntry[]): void {
      const rows: BankWrite[] = [];
      for (const entry of entries) {
        const q = bankQuestion(entry, o.personal());
        if (!q) continue;
        const key = `${q.labelKey}|${q.kind}`;
        const intent = found.get(q.labelKey) ?? null;
        const state = `${q.outcome}|${intent ?? ""}|${q.options.length}`;
        const before = written.get(key);
        if (before === state) continue;
        written.set(key, state);
        const catalogId = catalogIdFor({ label: q.label, kind: q.kind, required: entry.required }, known);
        rows.push({ ...q, catalogId, intent, counted: before === undefined });
      }
      if (rows.length === 0) return;
      queue = queue.then(() => recordQuestions(o.db, o.userId, siteOf(o.jobUrl), rows)).catch(warn);
    },
    /** For tests: everything handed over so far is written. */
    settled: (): Promise<void> => queue,
  };
}
