/**
 * The last read before "Next" or the final review: every field this run wrote still holds its answer, still an offered
 * one. A field that lost it is written once more through the same guarded path; one that still does not hold it goes to
 * the user (NOT_STUCK). Reading only, apart from that one rewrite. Never logs a value.
 */
import { sameValue } from "@/domain/field-format";
import { normalizeOptionText } from "@/domain/form-field-mapping";
import { ActionError } from "./greenhouse/actions";
import { withValues, type LocatedField } from "./recheck";
import type { Eyes, Looked } from "./eyes/eyes";
import type { AutomationLog, PageLike } from "./types";

export interface Written {
  key: string;
  kind: string;
  /** What was written. Absent = only "is there something" can be checked (suggestions, ranked picks, files). */
  expected?: readonly string[] | undefined;
  /** The options offered when it was written. */
  options?: readonly string[] | undefined;
}

export interface Shown {
  filled: boolean;
  value?: string | readonly string[] | undefined;
  options?: readonly string[] | undefined;
}

const TEXT_KINDS: ReadonlySet<string> = new Set(["text", "textarea", "email", "tel", "url"]);
const CHOICE_KINDS: ReadonlySet<string> = new Set(["select", "radio", "yesno", "checkboxes"]);

export function holds(w: Written, now: Shown): boolean {
  if (!now.filled) return false;
  if (!w.expected || w.expected.length === 0) return true;
  const held = now.value === undefined ? [] : typeof now.value === "string" ? [now.value] : [...now.value];
  if (TEXT_KINDS.has(w.kind)) {
    const [wanted] = w.expected;
    return held.length !== 1 || wanted === undefined || sameValue(wanted, held[0] ?? "");
  }
  if (!CHOICE_KINDS.has(w.kind)) return true;
  const offeredThen = new Set((w.options ?? []).map(normalizeOptionText));
  const offeredNow = new Set((now.options ?? w.options ?? []).map(normalizeOptionText));
  const wanted = w.expected.map(normalizeOptionText).filter((v) => offeredThen.has(v));
  if (wanted.some((v) => !offeredNow.has(v))) return false;
  // A value that reads like none of the options cannot be judged (the page words its answer its own way).
  const chosen = held.map(normalizeOptionText).filter((v) => offeredNow.has(v));
  return chosen.length === 0 || wanted.every((v) => chosen.includes(v));
}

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
  opts: { page: PageLike; read(): Promise<ReadonlyArray<LocatedField & { key: string }>>; signal: AbortSignal; log: AutomationLog; eyes?: Eyes | undefined },
): Promise<string[]> {
  if (redo.size === 0) return [];
  let fields: ReadonlyArray<LocatedField & { key: string }> = [];
  const read = async (): Promise<Map<string, Shown>> => {
    fields = await opts.read();
    // Values that cannot be read leave the presence check, which the enumeration already gave.
    const values = await withValues(opts.page, fields).catch(() => []);
    return new Map(fields.map((f, i) => [f.key, { filled: f.filled, value: expectedOf(values[i]?.value), options: f.options }]));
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
  return result.lost;
}
