/**
 * How a dropdown that could not be filled behaved, in a form that can be replayed and shared (real-forms-player.ts).
 * Pure. A search is typed from the user's own answer (a school, a city), so what was typed, and what came back for it,
 * are kept only as the PLACE each word has in the answer: "University of North Carolina Wilmington" is
 * "University of {1} {2} {3}", another school is "Xxxxxxx University". A list nobody searched is the site's own wording.
 */
import { z } from "zod";

export const MAX_LIST_SEARCHES = 10;
export const MAX_LISTED = 60;
const MAX_OPTION = 120;

const searchSchema = z.object({
  /** What was typed, words replaced; "" = the list as it opens. */
  typed: z.string().max(200),
  /** Enter ran the search. */
  enter: z.boolean(),
  /** "empty" = the site said there is nothing; "silent" = no answer came. */
  answer: z.enum(["listed", "empty", "silent"]),
  /** How many options were listed; `options` holds at most `MAX_LISTED` of them. */
  count: z.number().int().min(0).max(100_000),
  options: z.array(z.string().max(MAX_OPTION)).max(MAX_LISTED),
});

export const listBehaviorSchema = z.object({
  /** prompt / dropdown: Workday's search box and button. combobox: a box with suggestions. menu: a pick-only opener. */
  widget: z.enum(["prompt", "dropdown", "combobox", "menu"]),
  searches: z.array(searchSchema).max(MAX_LIST_SEARCHES),
  /** What closed the list after it gave no answer; "stayed" = nothing did. Absent = not looked at. */
  closed: z.enum(["blur", "escape", "click", "stayed"]).optional(),
});
export type ListBehavior = z.infer<typeof listBehaviorSchema>;

export const formFailureSchema = z.object({
  label: z.string().max(2000),
  kind: z.string().max(40),
  /** The scan's name for a widget, for a field whose list was never opened. */
  widget: z.string().max(40).optional(),
  required: z.boolean(),
  outcome: z.string().max(60),
  list: listBehaviorSchema.optional(),
  /** Something lay over the field: why (action-cause.ts), and the failed list above it, where there was one. */
  covered: z.object({ cause: z.string().max(40), by: z.string().max(2000).nullable() }).optional(),
});
export type FormFailure = z.infer<typeof formFailureSchema>;
export const MAX_FORM_FAILURES = 20;
export const formFailuresSchema = z.array(formFailureSchema).max(MAX_FORM_FAILURES);

// ---------- words ----------

/** Words any list of schools or places may hold: they say nothing about whose search it was. */
const COMMON: ReadonlySet<string> = new Set([
  "university", "universities", "college", "institute", "school", "of", "the", "at", "and", "in", "for", "or", "my", "is", "a", "to",
  "other", "not", "listed", "none", "no", "items", "item", "results", "result", "matches", "found", "select", "one", "add", "create", "new",
]);
const WORD = /\{\d+(?::\d+)?\}|[\p{L}\p{N}]+/gu;

/** The answer's own words, in the order of its spellings: what `{n}` counts. Recording and replay must agree on it. */
export function answerWords(spellings: readonly string[]): string[] {
  const words = spellings.flatMap((s) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
  return [...new Set(words)].filter((w) => !COMMON.has(w));
}

const blank = (word: string): string => word.slice(0, 14).replace(/\p{Lu}/gu, "X").replace(/\p{N}/gu, "9").replace(/[^X9]/gu, "x");

/** The text with every telling word replaced: `{n}` = the answer's nth word, `{n:4}` = its first 4 letters, the rest x-ed out. */
export function hideWords(text: string, words: readonly string[]): string {
  return text.replace(WORD, (word) => {
    if (word.startsWith("{")) return word;
    const w = word.toLowerCase();
    if (COMMON.has(w)) return word;
    const at = words.indexOf(w);
    if (at >= 0) return `{${at + 1}}`;
    const start = w.length >= 3 ? words.findIndex((x) => x.startsWith(w)) : -1;
    return start >= 0 ? `{${start + 1}:${w.length}}` : blank(word);
  });
}

// ---------- recording ----------

const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((t, i) => t === b[i]);

/** One attempt at a list. Holds the typed words only until `safe()`; never log or keep the trace itself. */
export class ListTrace {
  private readonly searches: { typed: string; enter: boolean; empty: boolean; options: readonly string[] }[] = [];
  closed: ListBehavior["closed"];

  constructor(
    private readonly widget: ListBehavior["widget"],
    /** The answer and its other spellings. */
    private readonly spellings: readonly string[] = [],
  ) {}

  saw(typed: string, options: readonly string[], more: { enter?: boolean; empty?: boolean } = {}): void {
    if (this.searches.length < MAX_LIST_SEARCHES) this.searches.push({ typed, options, enter: more.enter === true, empty: more.empty === true });
  }

  /** What may be kept. Null = the list was never read. */
  safe(): ListBehavior | null {
    if (this.searches.length === 0) return null;
    const words = answerWords(this.spellings);
    return {
      widget: this.widget,
      ...(this.closed ? { closed: this.closed } : {}),
      searches: this.searches.map((s) => {
        // A list that still shows an earlier search's answer is that search's, whatever the box holds now.
        const searched = s.typed.trim() !== "" || this.searches.some((o) => o.typed.trim() !== "" && o.options.length > 0 && same(o.options, s.options));
        const texts = s.options.map((o) => o.replace(/\s+/g, " ").trim());
        const shown = searched ? texts.map((o) => hideWords(o, words)) : texts;
        return {
          typed: hideWords(s.typed.replace(/\s+/g, " ").trim().slice(0, 100), words).slice(0, 200),
          enter: s.enter,
          answer: s.options.length > 0 ? ("listed" as const) : s.empty ? ("empty" as const) : ("silent" as const),
          count: s.options.length,
          options: fewer(shown).map((o) => o.slice(0, MAX_OPTION)),
        };
      }),
    };
  }
}

/** At most `MAX_LISTED`: those holding a word of the answer first, in the list's own order. */
function fewer(options: readonly string[]): string[] {
  if (options.length <= MAX_LISTED) return [...options];
  const near = options.flatMap((o, i) => (/\{\d/.test(o) ? [i] : []));
  const rest = options.flatMap((o, i) => (/\{\d/.test(o) ? [] : [i]));
  return [...near, ...rest].slice(0, MAX_LISTED).sort((a, b) => a - b).flatMap((i) => options[i] ?? []);
}

/** The last recording of each field that could not be filled, by selector. Safe forms only. */
export class ListTraces {
  private readonly kept = new Map<string, ListBehavior>();

  of(selector: string): ListBehavior | undefined {
    return this.kept.get(selector);
  }

  async run(selector: string, trace: ListTrace, work: () => Promise<void>): Promise<void> {
    this.kept.delete(selector);
    try {
      await work();
    } catch (e) {
      const seen = trace.safe();
      if (seen) this.kept.set(selector, seen);
      throw e;
    }
  }
}

/** Every option's telling words x-ed out too, for lists that can say where someone lives (a county list hangs on the state). */
export const hideList = (list: ListBehavior): ListBehavior => ({
  ...list,
  searches: list.searches.map((s) => ({ ...s, options: s.options.map((o) => hideWords(o, []).slice(0, MAX_OPTION)) })),
});

// ---------- a page made of the failed fields ----------

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const ENTRY = / \((Work Experience|Education) (\d{1,2})\)$/;
/** A field of a saved job or school: a look-only read leaves those out, they are answered from the history. */
export const inSavedEntry = (label: string): boolean => ENTRY.test(label);
/** The question without its mark and without the "(Education 1)" the scan adds. */
export const bareQuestion = (label: string): string => label.replace(ENTRY, "").replace(/\s*\*\s*$/, "").trim();

/**
 * For a page that may not be copied (it already held answers) or did not hold the field yet: the failed fields alone, in
 * page order, with the site's usual markup around them. No page text but the questions.
 */
export function failedFieldsPage(failures: readonly FormFailure[], workday: boolean): string {
  const field = (f: FormFailure, i: number): string => {
    const id = `f${i + 1}`;
    const star = f.required ? '<abbr title="required">*</abbr>' : "";
    const label = `<label for="${id}">${escapeHtml(bareQuestion(f.label))}${star}</label>`;
    const required = f.required ? ' aria-required="true"' : "";
    const widget = f.list?.widget ?? f.widget;
    let control = `<input type="text" id="${id}"${required}>`;
    if (widget === "prompt") {
      control = `<div data-automation-id="multiSelectContainer"><ul data-automation-id="selectedItemList" role="listbox"></ul><div data-automation-id="multiselectInputContainer"><input id="${id}" data-automation-id="searchBox" placeholder="Search" autocomplete="off"></div></div>`;
    } else if (widget === "dropdown" || widget === "menu") {
      control = `<button type="button" id="${id}" aria-haspopup="listbox"${required}>Select One</button>`;
    } else if (f.kind === "combobox") {
      control = `<input type="text" id="${id}" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="${id}-list"${required}>`;
    } else if (f.kind === "textarea") control = `<textarea id="${id}"${required}></textarea>`;
    return `<div data-automation-id="formField-${id}">${label}${control}</div>`;
  };
  const groups = new Map<string, string[]>();
  failures.forEach((f, i) => {
    const entry = ENTRY.exec(f.label);
    const group = entry ? `${entry[1]} ${entry[2]}` : "";
    groups.set(group, [...(groups.get(group) ?? []), field(f, i)]);
  });
  const body = [...groups]
    .map(([name, fields], i) => (name ? `<div role="group" aria-labelledby="g${i + 1}"><h4 id="g${i + 1}">${name}</h4>${fields.join("\n")}</div>` : fields.join("\n")))
    .join("\n");
  const title = workday && [...groups.keys()].some(Boolean) ? "My Experience" : "Application";
  return `<!doctype html>\n<html><head><meta charset="utf-8"><title>Apply</title></head><body><main><h2>${title}</h2>\n${body}\n</main></body></html>\n`;
}
