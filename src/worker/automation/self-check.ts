/**
 * The last read before "Next" or the final review: every field this run wrote still holds its answer, still an offered
 * one. A field that lost it is written once more through the same guarded path; one that still does not hold it goes to
 * the user (NOT_STUCK). Reading only, apart from that one rewrite. Never logs a value.
 */
import { holds, type Shown, type Written } from "@/domain/held-answer";
import { fieldKeys } from "@/domain/proof";
import type { Answer } from "./proof";
import { ActionError } from "./greenhouse/actions";
import { withValues, type LocatedField } from "./recheck";
import type { Eyes, Looked } from "./eyes/eyes";
import type { AutomationLog, PageLike } from "./types";

export { holds, type Shown, type Written };

/** The strings of a written answer; undefined when it cannot be compared. */
export const expectedOf = (value: unknown): string[] | undefined =>
  typeof value === "string" ? [value] : Array.isArray(value) && value.every((v): v is string => typeof v === "string") ? value : undefined;

export interface SelfCheckResult {
  checked: number;
  refilled: number;
  lost: string[];
}

export async function selfCheck(
  written: readonly Written[],
  page: {
    /** Read-only. A key that is missing has left the page, which is not a lost answer. */
    read(): Promise<ReadonlyMap<string, Shown>>;
    refill(key: string): Promise<void>;
    /** How those the DOM says are fine look (eyes/eyes.ts). Only `hard` can take a field back. */
    look?(items: readonly Written[], again: boolean): Promise<Looked>;
    /** Keys that stay filled but do not look right: flagged for the user to check. */
    doubt?(keys: readonly string[]): void;
  },
  signal: AbortSignal,
): Promise<SelfCheckResult> {
  if (written.length === 0) return { checked: 0, refilled: 0, lost: [] };
  const inspect = async (items: readonly Written[], again: boolean) => {
    signal.throwIfAborted();
    const now = await page.read();
    const failed = (w: Written) => {
      const shown = now.get(w.key);
      return shown !== undefined && !holds(w, shown);
    };
    const seen = page.look ? await page.look(items.filter((w) => now.has(w.key) && !failed(w)), again) : null;
    return { failed: items.filter((w) => failed(w) || seen?.hard.has(w.key)), seen };
  };
  const first = await inspect(written, false);
  const retry = written.filter((w) => first.failed.includes(w) || first.seen?.refill.has(w.key));
  for (const w of retry) {
    signal.throwIfAborted();
    try {
      await page.refill(w.key);
    } catch (e) {
      signal.throwIfAborted();
      if (!(e instanceof ActionError)) throw e;
    }
  }
  const second = retry.length > 0 ? await inspect(retry, true) : null;
  const lost = second ? second.failed.map((w) => w.key) : [];
  // Odd-looking but holding its answer: what was not written again keeps the first verdict.
  const doubtful = [...[...(first.seen?.soft ?? [])].filter((k) => !retry.some((w) => w.key === k)), ...(second?.seen?.soft ?? [])].filter((k) => !lost.includes(k));
  if (doubtful.length > 0) page.doubt?.(doubtful);
  return { checked: written.length, refilled: retry.length - lost.length, lost };
}

/** One write of an adapter's run: what to look for afterwards, and how to write it once more. */
export interface Redo {
  expected?: readonly string[] | undefined;
  write(): Promise<void>;
}

/**
 * The adapters' last read before the handoff: `selfCheck` over everything written (rules, matched options and AI), with
 * values read the way the review screen reads them (never EEO). Returns the keys that would not stay.
 */
export async function finalCheck(
  redo: ReadonlyMap<string, Redo>,
  opts: {
    page: PageLike;
    read(): Promise<ReadonlyArray<LocatedField & { key: string }>>;
    signal: AbortSignal;
    log: AutomationLog;
    eyes?: Eyes | undefined;
    /** Receives what was written, for the proof check before the handoff (proof.ts). */
    keep?(answers: Answer[]): void;
  },
): Promise<string[]> {
  if (redo.size === 0) return [];
  let fields: ReadonlyArray<LocatedField & { key: string }> = [];
  let last = new Map<string, Shown>();
  const read = async (): Promise<Map<string, Shown>> => {
    fields = await opts.read();
    // Values that cannot be read leave the presence check, which the enumeration already gave.
    const values = await withValues(opts.page, fields).catch(() => []);
    return (last = new Map(fields.map((f, i) => [f.key, { filled: f.filled, value: expectedOf(values[i]?.value), options: f.options }])));
  };
  const first = await read();
  const written: Written[] = fields.flatMap((f) => {
    const item = redo.get(f.key);
    // The options as first read: a choice must still be one of them.
    return item ? [{ key: f.key, kind: f.kind, expected: item.expected, options: first.get(f.key)?.options }] : [];
  });
  let used = false;
  const result = await selfCheck(
    written,
    {
      read: async () => (used ? read() : ((used = true), first)),
      refill: async (key) => redo.get(key)?.write(),
      ...(opts.eyes
        ? {
            look: (items: readonly Written[], again: boolean) =>
              opts.eyes!.check(items.flatMap((w) => {
                const field = fields.find((f) => f.key === w.key);
                return field ? [{ ...w, selector: field.selector, label: field.label }] : [];
              }), again),
            doubt: (keys: readonly string[]) => opts.eyes!.doubt(fields.flatMap((f) => (keys.includes(f.key) ? [f.label] : []))),
          }
        : {}),
    },
    opts.signal,
  );
  opts.log("agent.selfcheck", { checked: result.checked, refilled: result.refilled, reformatted: 0 });
  if (opts.keep) {
    const places = fieldKeys(fields);
    opts.keep(
      fields.flatMap((f, i) => {
        const item = redo.get(f.key);
        if (!item) return [];
        const nth = Number(places[i]?.split("|")[0] ?? 0);
        const value = last.get(f.key)?.value;
        return [{
          label: f.label, nth, kind: f.kind, expected: item.expected, options: written.find((w) => w.key === f.key)?.options,
          seen: value === undefined ? undefined : typeof value === "string" ? [value] : value,
          write: () => item.write(),
        }];
      }),
    );
  }
  return result.lost;
}
