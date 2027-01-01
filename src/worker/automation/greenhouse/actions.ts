import { z } from "zod";
import { ListTrace, ListTraces } from "@/domain/form-copy-lists";
import { chooseComboboxOption, searchQueries, type ComboboxMatch, normalizeOptionText } from "@/domain/form-field-mapping";
import type { DomWindow } from "../generic/dom";
import type { FileUpload, LocatorLike, PageLike } from "../types";
import { EMPLOYMENT_ADD_SELECTOR } from "./employment";
import { APPLY_SELECTOR } from "./enumerate";
import { movedIsDone } from "../steady-read";
import { actionCause, type ActionCause } from "@/domain/action-cause";

/**
 * The ONLY code that touches the page's controls. Everything the Greenhouse adapter is allowed to do is a method here:
 * fill, selectOption, check, setInputFiles, clicking a react-select option (role=option), clicking a combobox's own
 * input (to open its menu), typing a search into it, clicking the page's own "Apply" anchor/button, and the employment
 * section's own "Add another" (employment.ts). There is no
 * generic click, and no generic key press: the ONE narrow exception is press(), which only accepts exactly
 * "ControlOrMeta+a" and "Backspace" (clearing a combobox's search box; anything else throws REFUSED). Enter and Tab are
 * never pressed, so nothing can reach a submit control.
 * Every action runs under a timeout and throws ActionError (never including values) so one bad field becomes a
 * human handoff instead of a crashed run. Actions are serialized through an ActionQueue (no two ever overlap).
 */

/** Page-content diagnostics for NO_OPTION: how many options the menu showed and a few (capped) texts. Never the wanted value. */
export interface OptionsInfo {
  optionsSeen: number;
  optionsSample: string[];
  /** How each search of a list went, in counts only. */
  trail?: string;
}

const POLL_MS = 150;
/** A non-empty list is stable once this many consecutive polls show the same texts. These polls always run. */
const STABLE_POLLS = 3;
/** Each wait may overrun optionWaitMs by the polls that always run. */
const POLL_SLACK_MS = STABLE_POLLS * POLL_MS;
/** A remote search shows a stale "No options" before "Loading...": only one that lasts this long is believed. */
export const NO_OPTIONS_SETTLE_MS = 900;
/** How long a settled list that matches nothing is given to be replaced by late results before the next query. */
const STALE_RECHECK_MS = 450;
const SAMPLE_MAX_OPTIONS = 4;
const SAMPLE_MAX_CHARS = 40;

/** Where inside a field action a timeout struck. */
export type ActionStep = "open" | "type" | "poll" | "click";

/** In-page: a native select's choices as they are now. Focus only (some lists load on it): no key, click or write. */
export function readSelectOptions(arg: { selector: string }): string[] | null {
  const dom = (window as unknown as { __applyosDom?: { first(selector: string): Element | null } }).__applyosDom;
  const el = dom ? dom.first(arg.selector) : document.querySelector(arg.selector);
  if (!el || el.tagName !== "SELECT") return null;
  const select = el as HTMLSelectElement;
  select.focus();
  if (document.activeElement !== select) select.dispatchEvent(new FocusEvent("focus"));
  return Array.from(select.options)
    .map((o) => ({ skip: o.disabled || o.value === "", text: (o.textContent ?? "").replace(/\s+/g, " ").trim() }))
    .filter((o) => !o.skip && !/^(select\b|choose\b|please\b|--|\u2014)/i.test(o.text))
    .map((o) => o.text)
    // As many as the adapters read: a school list can hold 3,000.
    .slice(0, 10000);
}

/** What a list that holds nothing fitting offered (page text, capped). */
export const offeredOptions = (texts: readonly string[]): OptionsInfo => ({
  optionsSeen: texts.length,
  optionsSample: texts.slice(0, SAMPLE_MAX_OPTIONS).map((t) => t.slice(0, SAMPLE_MAX_CHARS)),
});

export class ActionError extends Error {
  readonly step?: ActionStep;
  readonly optionsSeen?: number;
  readonly optionsSample?: string[];
  readonly trail?: string;
  /** How (or whether) the field's own menu was located, plus structure-only diagnostics. Never contains text or values. */
  readonly via?: MenuVia;
  readonly diag?: MenuDiag;
  /** Why it failed, where that is known: a code, never the driver's words. */
  causeCode?: ActionCause;

  constructor(
    readonly code: "REFUSED" | "TIMEOUT" | "FAILED" | "NO_OPTION" | "NOT_STUCK" | "ACTOR_STUCK",
    options?: OptionsInfo & { via?: MenuVia; diag?: MenuDiag },
    step?: ActionStep,
  ) {
    super(`field action failed: ${code}`);
    this.step = step;
    if (options) {
      this.optionsSeen = options.optionsSeen;
      this.optionsSample = options.optionsSample;
      if (options.trail) this.trail = options.trail;
      this.via = options.via;
      this.diag = options.diag;
    }
  }
}

/** Playwright's fill() does not trigger react-select's onInputChange, so searches are typed; typing never includes Enter/Tab. */
const TYPE_DELAY_MS = 25;
/** The only keys press() may send: select-all + delete, to clear a combobox search box. */
const ALLOWED_KEYS: ReadonlySet<string> = new Set(["ControlOrMeta+a", "Backspace"]);

const SUBMIT_LIKE = /submit|send (my )?application|finish application/i;

/** Selectors that may denote a dropdown option; resolveOwnMenu keeps only the visible ones that belong to ONE input. */
export const MENU_OPTION_SELECTORS: readonly string[] = [
  '[role="option"]',
  '[id^="react-select-"][id*="-option-"]',
  '[class*="select__option"]',
  '[class*="option"][id*="option"]',
];

const MENU_VIA = ["controls", "activedescendant", "ancestor", "instance", "none"] as const;
export type MenuVia = (typeof MENU_VIA)[number];

const menuDiagSchema = z.object({
  expanded: z.string().max(40).nullable(),
  hasControls: z.boolean(),
  hasActiveDesc: z.boolean(),
  inputId: z.string().max(60),
  ancestorClasses: z.array(z.string().max(60)).max(8),
});
export type MenuDiag = z.infer<typeof menuDiagSchema>;

const menuProbeSchema = z.object({
  texts: z.array(z.string().max(500)).max(500),
  via: z.enum(MENU_VIA),
  diag: menuDiagSchema,
  /** The field's own menu is open and shows a "No options" notice (no option elements). */
  noOptions: z.boolean().default(false),
  /** The field's own menu shows a "Loading..." notice: a search is still running. */
  loading: z.boolean().default(false),
  /** A list the server fills after a delay (Oracle Recruiting's cx-select, or any grid). */
  remote: z.boolean().default(false),
});
export type MenuProbe = z.infer<typeof menuProbeSchema>;

export interface ResolveMenuArg {
  inputSelector: string;
  optionSelectors: readonly string[];
}

/**
 * Finds the visible option elements that belong to THIS input's own menu (never page-global ones: stale menus of
 * earlier fields and the phone-country list are other inputs' options), tags them data-applyos-opt="<i>" (clearing the
 * previous tags) and returns their texts. Self-contained: it runs in the page (no imports, no module closures).
 * Ownership, first hit wins: aria-controls/aria-owns -> aria-activedescendant's listbox -> the input's own .select-shell
 * (else the nearest ancestor holding options and exactly one combobox input) -> react-select ids derived from the
 * input's id (option id prefix / listbox id).
 */
export function resolveOwnMenu(arg: ResolveMenuArg): unknown {
  const COMBO = 'input[role="combobox"], [aria-haspopup="listbox"] input, input[aria-autocomplete]';
  const emptyDiag = { expanded: null, hasControls: false, hasActiveDesc: false, inputId: "other", ancestorClasses: [] as string[] };
  // Installed by the generic filler only (generic/dom.ts): the same reads, through open shadow roots.
  const dom = (window as DomWindow).__applyosDom;
  const find = (sel: string): Element[] => (dom ? dom.all(sel) : Array.from(document.querySelectorAll(sel)));
  const up = (el: Element): Element | null => (dom ? dom.up(el) : el.parentElement);
  const closest = (el: Element, sel: string): Element | null => (dom ? dom.closest(el, sel) : el.closest(sel));
  const inside = (root: Element, sel: string): Element[] => (dom ? dom.all(sel, root) : Array.from(root.querySelectorAll(sel)));
  const holds = (a: Element, b: Element): boolean => (dom ? dom.contains(a, b) : a.contains(b));
  const textOf = (n: Node): string => (n.nodeType === 3 ? n.textContent || "" : dom ? dom.nodes(n).map(textOf).join("") : n.textContent || "");
  // Also in a list that has closed and stayed on the page: a left-over mark would name two options.
  for (const old of dom ? dom.every("[data-applyos-opt]") : find("[data-applyos-opt]")) old.removeAttribute("data-applyos-opt");
  const input = dom ? dom.first(arg.inputSelector) : document.querySelector(arg.inputSelector);
  if (!input) return { texts: [], via: "none", diag: emptyDiag };

  const isVisible = (el: Element): boolean => {
    const h = el as HTMLElement;
    if (!(h.offsetParent !== null || el.getClientRects().length > 0)) return false;
    const st = window.getComputedStyle(el);
    return st.display !== "none" && st.visibility !== "hidden";
  };
  const candidates = find(arg.optionSelectors.join(", ")).filter(isVisible);
  const within = (root: Element | null): Element[] => (root ? candidates.filter((c) => c !== root && holds(root, c)) : []);
  const byId = (id: string): Element | null => (dom ? dom.byId(input, id) : document.getElementById(id));

  const owner = closest(input, '[aria-haspopup="listbox"][aria-owns], [aria-haspopup="listbox"][aria-controls]');
  const controlsId = (input.getAttribute("aria-controls") || input.getAttribute("aria-owns") || owner?.getAttribute("aria-owns") || owner?.getAttribute("aria-controls") || "").trim();
  const activeId = (input.getAttribute("aria-activedescendant") || "").trim();
  const idAttr = input.getAttribute("id") || "";
  const shell = closest(input, ".select-shell");

  const ancestorClasses: string[] = [];
  let box: Element | null = up(input);
  for (let i = 0; i < 8 && box; i += 1) {
    const cls = (box.getAttribute("class") || "").split(/\s+/).filter((t) => t.length > 0).join(" ");
    ancestorClasses.push(cls.slice(0, 60));
    box = up(box);
  }
  const diag = {
    expanded: input.getAttribute("aria-expanded"),
    hasControls: controlsId !== "",
    hasActiveDesc: activeId !== "",
    inputId: idAttr === "" ? "other" : idAttr.slice(0, 60),
    ancestorClasses,
  };

  let owned: Element[] = [];
  let via = "none";
  if (controlsId !== "") {
    owned = within(byId(controlsId));
    if (owned.length > 0) via = "controls";
  }
  // A grid-shaped list (Oracle): its rows or cells are the options, only inside the list the input names.
  const controlled = controlsId !== "" ? byId(controlsId) : null;
  const grid = controlled ? (controlled.matches('[role="grid"]') ? controlled : (inside(controlled, '[role="grid"]')[0] ?? null)) : null;
  if (owned.length === 0 && controlled) {
    const rows = inside(controlled, '[role="row"]').flatMap((row) => {
      const cells = inside(row, '[role="gridcell"]').filter(isVisible);
      const [only] = cells;
      return cells.length === 0 ? [] : [cells.length === 1 && only ? only : row];
    });
    owned = (rows.length > 0 ? rows : inside(controlled, '[role="gridcell"]')).filter(isVisible);
    if (owned.length > 0) via = "controls";
  }
  if (owned.length === 0 && activeId !== "") {
    const active = byId(activeId);
    const list = active ? closest(active, '[role="listbox"], [class*="menu"], [class*="listbox"]') : null;
    owned = within(list);
    if (owned.length > 0) via = "activedescendant";
  }
  if (owned.length === 0 && shell) {
    // Greenhouse renders each field's menu inside its own .select-shell: never look wider than that.
    owned = within(shell);
    if (owned.length > 0) via = "ancestor";
  } else if (owned.length === 0) {
    let anc: Element | null = up(input);
    for (let i = 0; i < (dom ? 16 : 8) && anc; i += 1) {
      const combos = inside(anc, COMBO).length;
      if (combos > 1) break; // wider than this field: every higher ancestor is too
      const here = within(anc);
      // A component's box may carry no ARIA at all: then the ancestor must hold no other control.
      const alone = dom !== undefined && combos === 0 && inside(anc, "input:not([type=hidden]), select, textarea").every((c) => c === input);
      if (here.length > 0 && (combos === 1 || alone)) {
        owned = here;
        via = "ancestor";
        break;
      }
      anc = up(anc);
    }
  }
  if (owned.length === 0 && idAttr !== "") {
    // react-select derives its option ids and listbox id from the input's id.
    const prefix = "react-select-" + idAttr + "-option-";
    owned = candidates.filter((c) => (c.getAttribute("id") || "").startsWith(prefix));
    if (owned.length === 0) owned = within(byId("react-select-" + idAttr + "-listbox"));
    if (owned.length > 0) via = "instance";
  }

  const texts: string[] = [];
  owned.forEach((el, i) => {
    el.setAttribute("data-applyos-opt", String(i));
    const cells = el.matches('[role="row"]') ? inside(el, '[role="gridcell"]') : [];
    texts.push((cells.length > 0 ? cells.map(textOf).join(" ") : textOf(el)).replace(/\s+/g, " ").trim().slice(0, 400));
  });
  const noticeRoot = shell ?? up(input);
  const noOptions = texts.length === 0 && noticeRoot !== null && inside(noticeRoot, '[class*="menu-notice--no-options"]').some(isVisible);
  const menuRoots = [noticeRoot, controlsId !== "" ? byId(controlsId) : null];
  const loading = menuRoots.some(
    (root) =>
      root !== null &&
      inside(root, '[class*="menu-notice"]').some(
        (el) => isVisible(el) && ((el.getAttribute("class") || "").includes("menu-notice--loading") || /^loading/i.test((el.textContent || "").trim())),
      ),
  );
  const remote = grid !== null || input.classList.contains("cx-select-input");
  return { texts, via, diag, noOptions, loading, remote };
}

/** After an option click: does this input's field now hold a value? Self-contained (runs in the page). */
export function fieldShowsValue(arg: { inputSelector: string }): boolean {
  const COMBO = 'input[role="combobox"], [aria-haspopup="listbox"] input, input[aria-autocomplete]';
  const dom = (window as DomWindow).__applyosDom;
  const up0 = (el: Element): Element | null => (dom ? dom.up(el) : el.parentElement);
  const inside = (root: Element, sel: string): number => (dom ? dom.all(sel, root).length : root.querySelectorAll(sel).length);
  const input = dom ? dom.first(arg.inputSelector) : document.querySelector(arg.inputSelector);
  if (!input) return false;
  if (input.getAttribute("aria-expanded") === "false") return true;
  if (input instanceof HTMLInputElement && input.value.trim() !== "") return true;
  let up: Element | null = up0(input);
  for (let i = 0; i < 8 && up; i += 1) {
    if (inside(up, COMBO) > 1) return false;
    if (inside(up, '[class*="single-value"], [class*="singleValue"]') > 0) return true;
    up = up0(up);
  }
  return false;
}

/** Takes focus off a combobox so its open menu closes and stops covering the next field. Self-contained; no key, no click. */
export function blurCombobox(): void {
  const dom = (window as DomWindow).__applyosDom;
  const el = dom ? dom.active() : document.activeElement;
  // A drawn dropdown that is not an input (react-widgets) closes its list the same way.
  if (el instanceof HTMLElement && (el.getAttribute("role") === "combobox" || (el instanceof HTMLInputElement && el.hasAttribute("aria-autocomplete")))) el.blur();
}

const sameTexts = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((t, i) => t === b[i]);

/** The step a running action is in, so a timeout can name it. */
interface Progress {
  step: ActionStep;
}

function mark(at: Progress | undefined, step: ActionStep): void {
  if (at) at.step = step;
}

/** How long a timed-out action is given to finish before its actor is declared stuck. */
/** Longer than the driver's own 15 s action limit (worker index.ts): a pending call must not poison the actor. */
export const STUCK_GRACE_MS = 16_000;

/** True when `done` settles within `ms`. */
async function settlesWithin(done: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([done.then(() => true), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Anything that is not already an ActionError is replaced, so nothing leaks (Playwright messages can quote selectors and values). */
const causeOf = (e: unknown): ActionCause => actionCause(e instanceof Error ? e.message : "");
const safeError = (e: unknown): ActionError => {
  if (e instanceof ActionError) return e;
  const error = new ActionError("FAILED");
  error.causeCode = causeOf(e);
  return error;
};

/** Runs a READ-ONLY step under a budget. Anything that touches the page goes through an ActionQueue instead. */
export async function runTimed<T>(work: () => Promise<T>, budgetMs: number): Promise<T> {
  const running = work();
  const done = Promise.allSettled([running]);
  if (!(await settlesWithin(done, budgetMs))) throw new ActionError("TIMEOUT");
  const [result] = await done;
  if (result.status === "rejected") throw safeError(result.reason);
  return result.value;
}

/**
 * One per actor: actions run strictly one at a time, each under a budget. On timeout the action's signal is aborted (its
 * page handle then refuses every further step) and the queue waits for the abandoned work to settle before anything else
 * may start. Work that does not settle within the grace period poisons the queue: every later action is refused with
 * ACTOR_STUCK, so nothing ever acts alongside it.
 */
export class ActionQueue {
  private tail: Promise<unknown> = Promise.resolve();
  private poisoned = false;

  constructor(
    private readonly graceMs: number = STUCK_GRACE_MS,
    private readonly onStuck?: () => void,
  ) {}

  run<T>(work: (signal: AbortSignal) => Promise<T>, budgetMs: number, at?: Progress): Promise<T> {
    const result = this.tail.then(() => this.runOne(work, budgetMs, at));
    this.tail = Promise.allSettled([result]); // the caller gets the rejection; the queue only waits
    return result;
  }

  private async runOne<T>(work: (signal: AbortSignal) => Promise<T>, budgetMs: number, at?: Progress): Promise<T> {
    if (this.poisoned) {
      const stuck = new ActionError("ACTOR_STUCK");
      stuck.causeCode = "ACTOR_STUCK";
      throw stuck;
    }
    const abort = new AbortController();
    const running = (async () => work(abort.signal))();
    const done = Promise.allSettled([running]);
    if (await settlesWithin(done, budgetMs)) {
      const [result] = await done;
      if (result.status === "rejected") throw safeError(result.reason);
      return result.value;
    }
    const timedOut = new ActionError("TIMEOUT", undefined, at?.step);
    abort.abort();
    if (!(await settlesWithin(done, this.graceMs))) {
      timedOut.causeCode = "ACTOR_STUCK";
      this.poisoned = true;
      this.onStuck?.();
    } else {
      // The abandoned call usually says what stood in its way.
      const [late] = await done;
      const cause = late.status === "rejected" ? causeOf(late.reason) : "OTHER";
      timedOut.causeCode = cause === "OTHER" ? "TIMEOUT" : cause;
    }
    throw timedOut;
  }
}

function abortableLocator(l: LocatorLike, signal: AbortSignal): LocatorLike {
  const step = <A extends unknown[], R>(fn: (...args: A) => Promise<R>) => {
    return async (...args: A): Promise<R> => {
      signal.throwIfAborted();
      return fn(...args);
    };
  };
  return {
    count: step(() => l.count()),
    fill: step((v: string) => l.fill(v)),
    click: step((options?: { timeout?: number }) => l.click(options)),
    press: step((key: string) => l.press(key)),
    pressSequentially: step((v: string, options?: { delay?: number }) => l.pressSequentially(v, options)),
    inputValue: step(() => l.inputValue()),
    isChecked: step(() => l.isChecked()),
    selectOption: step((v: string) => l.selectOption(v)),
    check: step(() => l.check()),
    setInputFiles: step((f: FileUpload) => l.setInputFiles(f)),
    nth: (i) => abortableLocator(l.nth(i), signal),
    allTextContents: step(() => l.allTextContents()),
    getAttribute: step((name: string) => l.getAttribute(name)),
    locator: (s) => abortableLocator(l.locator(s), signal),
  };
}

/** The page as one action sees it: once `signal` aborts, no further step reaches the browser. */
export function abortablePage(page: PageLike, signal: AbortSignal): PageLike {
  return {
    url: () => page.url(),
    goto: async (u) => {
      signal.throwIfAborted();
      return page.goto(u);
    },
    content: async () => {
      signal.throwIfAborted();
      return page.content();
    },
    locator: (s) => abortableLocator(page.locator(s), signal),
    waitForLoadState: async (state) => {
      signal.throwIfAborted();
      return page.waitForLoadState(state);
    },
    evaluate: async (fn, arg) => {
      signal.throwIfAborted();
      return page.evaluate(fn, arg);
    },
  };
}

export interface ActorConfig {
  fieldTimeoutMs: number;
  optionWaitMs: number;
  sleep: (ms: number) => Promise<void>;
  /** Grace for a timed-out action to finish (default STUCK_GRACE_MS). */
  stuckGraceMs?: number;
  /** Called once, when a timed-out action never finished and the actor stops acting. */
  onStuck?: () => void;
}

export interface ComboboxExtra {
  alt?: string[];
  match?: ComboboxMatch;
  keepSelected?: boolean;
  /** One search of the whole text, waited for once: what it does not suggest, no shorter search is tried for. */
  once?: boolean;
  /** Told which candidate matched, and the option's own text. */
  picked?: (target: string, option: string) => void;
}

export class GuardedActor {
  private readonly queue: ActionQueue;
  /** How the lists that gave no answer behaved, by field; never the words typed. */
  readonly lists = new ListTraces();

  constructor(
    private readonly page: PageLike,
    private readonly cfg: ActorConfig,
  ) {
    this.queue = new ActionQueue(cfg.stuckGraceMs, cfg.onStuck);
  }

  /** The page handle one action works through. */
  protected pageFor(signal: AbortSignal): PageLike {
    return abortablePage(this.page, signal);
  }

  protected timed<T>(work: (page: PageLike, raw: PageLike) => Promise<T>, budgetMs: number = this.cfg.fieldTimeoutMs, at?: Progress): Promise<T> {
    return this.queue.run((signal) => work(this.pageFor(signal), abortablePage(this.page, signal)), budgetMs, at);
  }

  private loc(page: PageLike, selector: string): LocatorLike {
    if (SUBMIT_LIKE.test(selector)) throw new ActionError("REFUSED");
    return page.locator(selector);
  }

  /** Types into a text-like field and checks the value stuck. */
  fillText(selector: string, value: string, kind: "text" | "textarea" | "email" | "tel" | "url"): Promise<void> {
    return this.timed(async (page) => {
      const l = this.loc(page, selector);
      // A widget that starts the box with the North American dial code keeps it in front of a ten-digit number.
      const before = kind === "tel" ? (await l.inputValue()).trim() : "";
      const prefix = /^\+1$/.test(before) && !value.trim().startsWith("+") && value.replace(/\D/g, "").length === 10 ? before : "";
      await l.fill(prefix ? `${prefix} ${value}` : value);
      const got = await l.inputValue();
      if (kind === "tel") {
        const digits = (v: string) => v.replace(/\D/g, "");
        const all = digits(value);
        const national = /^\s*\+?1\D/.test(value) || (all.length === 11 && all.startsWith("1")) ? all.slice(1) : all;
        const holds = (v: string) => digits(v) !== "" && digits(v).endsWith(national);
        if (holds(got)) return;
        // A masked or country-picking input rejected the written form: type the national digits, once.
        await l.fill(prefix ? `${prefix} ` : "");
        await l.pressSequentially(national, { delay: 25 });
        if (!holds(await l.inputValue())) throw new ActionError("NOT_STUCK");
        return;
      }
      const stuck =
        kind === "email" ? got.trim().toLowerCase() === value.trim().toLowerCase() : got.trim() === value.trim();
      if (!stuck) throw new ActionError("NOT_STUCK");
    });
  }

  /**
   * A native select's choices read again now, waiting briefly for a list that loads late. Null = it could not be read
   * here, and what was read earlier stands.
   */
  selectOptions(selector: string): Promise<string[] | null> {
    return this.timed(async (page) => {
      this.loc(page, selector);
      const until = Date.now() + this.cfg.optionWaitMs;
      let last = "";
      for (;;) {
        const texts: unknown = await page.evaluate(readSelectOptions, { selector });
        if (!Array.isArray(texts)) return null;
        const seen = texts.filter((t): t is string => typeof t === "string");
        const now = JSON.stringify(seen);
        if ((seen.length > 0 && now === last) || Date.now() >= until) return seen;
        last = now;
        await this.cfg.sleep(POLL_MS);
      }
    });
  }

  selectNative(selector: string, option: string): Promise<void> {
    return this.timed(async (page) => {
      const l = this.loc(page, selector);
      await l.selectOption(option);
      if ((await l.inputValue()).trim() === "") throw new ActionError("NOT_STUCK");
    });
  }

  checkRadio(optionSelector: string): Promise<void> {
    return this.timed(async (page) => {
      const l = this.loc(page, optionSelector);
      await l.check();
      if (!(await l.isChecked())) throw new ActionError("NOT_STUCK");
    });
  }

  /** Ticks one box of a checkbox group and checks it stayed ticked. */
  checkBox(optionSelector: string): Promise<void> {
    return this.checkRadio(optionSelector);
  }

  uploadResume(selector: string, file: FileUpload): Promise<void> {
    return this.timed(async (page) => {
      await this.loc(page, selector).setInputFiles(file);
    });
  }

  /** Narrow exception to "no generic key press": only the clear-search keys are ever sent. */
  private async press(l: LocatorLike, key: string): Promise<void> {
    if (!ALLOWED_KEYS.has(key)) throw new ActionError("REFUSED");
    await l.press(key);
  }

  /**
   * Clears a combobox's search text (select-all + Backspace); never Enter/Tab. With `keepSelected` (multi-selects) an
   * already empty box is left alone: react-select's Backspace there removes the last chosen value.
   */
  private async clearSearch(input: LocatorLike, keepSelected = false): Promise<void> {
    if (keepSelected && (await input.inputValue()) === "") return;
    await this.press(input, "ControlOrMeta+a");
    await this.press(input, "Backspace");
  }

  /** Sends one key to a field's input; refuses anything but the two clear-search keys. */
  pressKey(selector: string, key: string): Promise<void> {
    return this.timed(async (page) => {
      await this.press(this.loc(page, selector), key);
    });
  }

  /**
   * Types a search into a react-select input the way a person does: click (opens the menu), clear old text, type with
   * real key events. fill() would not open the menu. A menu that is open but still loading gets a second wait; one that
   * is still closed with no options is clicked once more (react-select opens on click) and re-polled.
   */
  protected async typeQuery(page: PageLike, input: LocatorLike, selector: string, query: string, keepSelected = false, at?: Progress, once = false): Promise<{ probe: MenuProbe; stable: boolean }> {
    mark(at, "open");
    await input.click();
    await this.clearSearch(input, keepSelected);
    mark(at, "type");
    await input.pressSequentially(query, { delay: TYPE_DELAY_MS });
    if (!once) return this.settledMenu(page, input, selector, at);
    mark(at, "poll");
    const first = await this.stableMenu(page, selector);
    // Waited for again only while something is visibly still coming; an empty box of suggestions is not.
    const coming = first.probe.remote || first.probe.loading || first.probe.diag.expanded === "true";
    return !first.stable && coming ? this.stableMenu(page, selector) : first;
  }

  protected async settledMenu(page: PageLike, input: LocatorLike, selector: string, at?: Progress): Promise<{ probe: MenuProbe; stable: boolean }> {
    mark(at, "poll");
    const first = await this.stableMenu(page, selector);
    if (first.stable) return first;
    // Clicking an open menu would close it: only wait longer.
    if (first.probe.diag.expanded === "true" || first.probe.remote) return this.stableMenu(page, selector);
    if (first.probe.texts.length > 0 || first.probe.noOptions || first.probe.loading) return first;
    mark(at, "open");
    await input.click();
    mark(at, "poll");
    return this.stableMenu(page, selector);
  }

  /** Time allowed for a combobox action that may type `queries` searches, each with two full menu waits. */
  private comboboxBudget(queries: number): number {
    return this.cfg.fieldTimeoutMs + (2 * (this.cfg.optionWaitMs + POLL_SLACK_MS) + NO_OPTIONS_SETTLE_MS + TYPE_DELAY_MS * 40) * queries;
  }

  /** Probes this input's own menu once (never page-global options) and tags its options for clicking. */
  private async probe(page: PageLike, selector: string): Promise<MenuProbe> {
    const raw = await page.evaluate(resolveOwnMenu, { inputSelector: selector, optionSelectors: MENU_OPTION_SELECTORS });
    const parsed = menuProbeSchema.safeParse(raw);
    if (!parsed.success) throw new ActionError("FAILED");
    return parsed.data;
  }

  /**
   * Polls (every POLL_MS, bounded by optionWaitMs) until the menu is stable, so one that is still loading or changing is
   * never acted on: the same non-empty texts on STABLE_POLLS consecutive polls, or "No options" seen without a break for
   * NO_OPTIONS_SETTLE_MS. A loading menu is never stable. At least STABLE_POLLS polls always run. `stable` is false on
   * timeout.
   */
  protected async stableMenu(page: PageLike, selector: string): Promise<{ probe: MenuProbe; stable: boolean }> {
    let deadline = Date.now() + this.cfg.optionWaitMs;
    let extended = false;
    let prev: string[] = [];
    let repeats = 0;
    let noOptionsSince: number | null = null;
    for (let polls = 1; ; polls += 1) {
      const probe = await this.probe(page, selector);
      // A server-filled list gets half as long again.
      if (probe.remote && !extended) {
        extended = true;
        deadline += this.cfg.optionWaitMs / 2;
      }
      const listed = !probe.loading && probe.texts.length > 0;
      repeats = !listed ? 0 : repeats > 0 && sameTexts(prev, probe.texts) ? repeats + 1 : 1;
      if (repeats >= STABLE_POLLS) return { probe, stable: true };
      prev = probe.texts;
      if (!probe.loading && probe.texts.length === 0 && probe.noOptions) {
        noOptionsSince ??= Date.now();
        if (Date.now() - noOptionsSince >= NO_OPTIONS_SETTLE_MS) return { probe, stable: true };
      } else noOptionsSince = null;
      if (polls >= STABLE_POLLS && Date.now() >= deadline) return { probe, stable: false };
      await this.cfg.sleep(POLL_MS);
    }
  }

  protected noOption(probe: MenuProbe): ActionError {
    const error = new ActionError("NO_OPTION", {
      optionsSeen: probe.texts.length,
      optionsSample: probe.texts.slice(0, SAMPLE_MAX_OPTIONS).map((t) => t.slice(0, SAMPLE_MAX_CHARS)),
      via: probe.via,
      diag: probe.diag,
    });
    error.causeCode = probe.texts.length > 0 ? "NO_MATCH" : probe.noOptions ? "EMPTY_LIST" : "NO_LIST";
    return error;
  }

  /** Clicks the option tagged by the last probe, then checks the field shows a value. */
  protected async clickOption(page: PageLike, selector: string, idx: number): Promise<void> {
    await page.locator(`[data-applyos-opt="${idx}"]`).click();
    // Some lists write the choice back a moment after the click.
    for (let waited = 0; !(await page.evaluate(fieldShowsValue, { inputSelector: selector })); waited += POLL_MS) {
      if (waited >= Math.min(this.cfg.optionWaitMs, 1500)) throw new ActionError("NOT_STUCK");
      await this.cfg.sleep(POLL_MS);
    }
  }

  /**
   * Types into a react-select input, then clicks the one matching role=option. react-select filters by a substring that
   * must really occur in the label, so `searchQueries` yields wanted, `extra.alt`, then shorter fallbacks; each is typed
   * in turn and the menu's options are scored against `wanted` (then the alternates), never against the query. A
   * "No options" menu that has settled moves on; a settled list that matches nothing is read once more first.
   */
  pickComboboxOption(selector: string, wanted: string, hints: string[], extra: ComboboxExtra = {}): Promise<void> {
    const targets = [wanted, ...(extra.alt ?? [])];
    const queries = extra.once ? [wanted] : searchQueries(wanted, extra.alt ?? []);
    const at: Progress = { step: "open" };
    const matchIn = (texts: string[]): number | null => {
      // Identical suggestions (a location listed twice) are one choice: the first of them.
      const norm = texts.map(normalizeOptionText);
      const firsts = texts.flatMap((_, i) => (norm.indexOf(norm[i] ?? "") === i ? [i] : []));
      const distinct = firsts.map((i) => texts[i] ?? "");
      for (const target of targets) {
        const found = chooseComboboxOption(distinct, target, hints, extra.match ?? "exact");
        const idx = found === null ? undefined : firsts[found];
        if (idx !== undefined && !SUBMIT_LIKE.test(texts[idx] ?? "")) {
          extra.picked?.(target, texts[idx] ?? "");
          return idx;
        }
      }
      return null;
    };
    const trace = new ListTrace("combobox", targets);
    return this.lists.run(selector, trace, () => this.timed(async (page) => {
      const input = this.loc(page, selector);
      await page.evaluate(blurCombobox, undefined);
      let last: MenuProbe | null = null;
      for (const query of queries) {
        const { probe, stable } = await this.typeQuery(page, input, selector, query, extra.keepSelected, at, extra.once);
        last = probe;
        trace.saw(query, probe.texts, { empty: probe.noOptions });
        if (!stable || probe.texts.length === 0) continue;
        let idx = matchIn(probe.texts);
        if (idx === null) {
          // The list may still be the previous search's: look once more before giving up on this query.
          await this.cfg.sleep(STALE_RECHECK_MS);
          const again = await this.probe(page, selector);
          last = again;
          if (!again.loading && !sameTexts(probe.texts, again.texts)) idx = matchIn(again.texts);
        }
        if (idx !== null) {
          mark(at, "click");
          await this.clickOption(page, selector, idx);
          return;
        }
      }
      await this.clearSearch(input, extra.keepSelected); // leave the search box empty so nothing half-typed remains
      // The typed words may have filtered the answer away: the whole list is read once and matched again.
      if (!extra.once && last) {
        const whole = await this.settledMenu(page, input, selector, at);
        trace.saw("", whole.probe.texts, { empty: whole.probe.noOptions });
        if (whole.stable && whole.probe.texts.length > 0) {
          const idx = matchIn(whole.probe.texts);
          if (idx !== null) {
            mark(at, "click");
            await this.clickOption(page, selector, idx);
            return;
          }
          if (whole.probe.texts.length > last.texts.length) last = whole.probe;
        }
      }
      await page.evaluate(blurCombobox, undefined); // and its list closed, so it covers nothing below
      throw this.noOption(last ?? (await this.probe(page, selector)));
    }, this.comboboxBudget(queries.length) + STALE_RECHECK_MS * queries.length, at));
  }

  /**
   * Picks by the caller's rule over the menu's own texts (ranges, names a typed filter would hide): first from the list
   * as it opens, then after typing `value` for menus that only list on a search.
   */
  pickComboboxBy(selector: string, value: string, choose: (texts: string[]) => number | null, keepSelected = false, search = true): Promise<void> {
    const at: Progress = { step: "open" };
    const trace = new ListTrace("combobox", [value]);
    return this.lists.run(selector, trace, () => this.timed(async (page) => {
      const input = this.loc(page, selector);
      await page.evaluate(blurCombobox, undefined);
      await input.click();
      await this.clearSearch(input, keepSelected);
      let { probe, stable } = await this.settledMenu(page, input, selector, at);
      let idx = stable ? choose(probe.texts) : null;
      const whole = probe;
      trace.saw("", probe.texts, { empty: probe.noOptions });
      // A ranked rule needs the whole list: a filtered one would change which option is "second".
      if (idx === null && search) {
        ({ probe, stable } = await this.typeQuery(page, input, selector, value, keepSelected, at));
        trace.saw(value, probe.texts, { empty: probe.noOptions });
        idx = stable ? choose(probe.texts) : null;
      }
      if (idx === null || SUBMIT_LIKE.test(probe.texts[idx] ?? "")) {
        await this.clearSearch(input, keepSelected);
        // What the list held, not what the typed word left of it.
        throw this.noOption(probe.texts.length >= whole.texts.length ? probe : whole);
      }
      mark(at, "click");
      await this.clickOption(page, selector, idx);
    }, this.comboboxBudget(2), at));
  }

  /**
   * Opens a react-select, reads its own menu without choosing anything, and closes it again. Empty when it only lists
   * after typing. A timeout is retried once (the abandoned attempt has settled by then).
   */
  async listComboboxOptions(selector: string): Promise<string[]> {
    try {
      return await this.listOnce(selector);
    } catch (e) {
      if (!(e instanceof ActionError) || e.code !== "TIMEOUT") throw e;
      try {
        return await this.listOnce(selector);
      } catch (again) {
        // A stuck actor refuses the retry: the timeout is what happened to this field.
        throw again instanceof ActionError && again.code === "ACTOR_STUCK" ? e : again;
      }
    }
  }

  private listOnce(selector: string): Promise<string[]> {
    const at: Progress = { step: "open" };
    return this.timed(async (page) => {
      const input = this.loc(page, selector);
      await page.evaluate(blurCombobox, undefined);
      await input.click();
      await this.clearSearch(input);
      const { probe, stable } = await this.settledMenu(page, input, selector, at);
      await page.evaluate(blurCombobox, undefined);
      return stable ? probe.texts : [];
    }, this.comboboxBudget(1), at);
  }

  /**
   * Text input with suggestions (Greenhouse "Location (City)"): types the value, then clicks the role=option containing
   * every `suggest` word. If none shows, the typed text is LEFT in place and NO_OPTION is thrown so a required field is
   * flagged for the human. Nothing else (no "Locate me") is ever clicked.
   */
  fillTextWithSuggestion(selector: string, value: string, suggest: string[]): Promise<void> {
    return this.timed(async (page) => {
      const input = this.loc(page, selector);
      await page.evaluate(blurCombobox, undefined);
      const { probe, stable } = await this.typeQuery(page, input, selector, value);
      const words = suggest.map((w) => w.toLowerCase()).filter(Boolean);
      const idx = probe.texts.findIndex((t) => words.every((w) => t.toLowerCase().includes(w)) && !SUBMIT_LIKE.test(t));
      if (!stable || words.length === 0 || idx < 0) throw this.noOption(probe);
      await this.clickOption(page, selector, idx);
    }, this.cfg.fieldTimeoutMs + 2 * (this.cfg.optionWaitMs + POLL_SLACK_MS) + NO_OPTIONS_SETTLE_MS + TYPE_DELAY_MS * value.length);
  }

  /** Clicks the page's own "Apply" control, which tagApplyControl() only tags when its text is exactly Apply / Apply Now / Apply for this job. */
  clickApply(): Promise<void> {
    return this.timed(async (page) => {
      await page.locator(APPLY_SELECTOR).click().catch(movedIsDone);
    });
  }

  /** Adds one empty job to the employment section: only the control tagEmploymentAdd() marked. */
  clickAddEmployment(): Promise<void> {
    return this.timed(async (page) => {
      await page.locator(EMPLOYMENT_ADD_SELECTOR).click();
    });
  }
}

const RESUME_GROUP = '[role="group"][aria-labelledby="upload-label-resume"]';
/** The `.file-upload` group selector enumeration reports for the resume field. */
export const RESUME_FILE_GROUP = '.file-upload[aria-labelledby="upload-label-resume"]';
export const RESUME_REMOVE_SELECTOR = `${RESUME_GROUP} button[type="button"][aria-label="Remove file"]`;
export const RESUME_INPUT_SELECTOR = `${RESUME_GROUP} input[type="file"]`;

/**
 * ONE extra click, which exists by the user's explicit approval for resume swaps: Greenhouse's "Remove file" on the
 * resume group, so a tailored resume the user approved can replace the uploaded one. Deliberately not part of
 * GuardedActor, so normal filling cannot call it: construct it only in resume-swap.ts.
 */
export class ResumeSwapActor {
  private readonly queue: ActionQueue;

  constructor(
    private readonly page: PageLike,
    private readonly cfg: ActorConfig,
  ) {
    this.queue = new ActionQueue(cfg.stuckGraceMs, cfg.onStuck);
  }

  /** Removes the uploaded resume and waits for the group's file input to come back. */
  removeUploadedResume(): Promise<void> {
    return this.queue.run(async (signal) => {
      const page = abortablePage(this.page, signal);
      const button = page.locator(RESUME_REMOVE_SELECTOR);
      if ((await button.count()) !== 1) throw new ActionError("REFUSED");
      const texts = [...(await button.allTextContents()), (await button.getAttribute("aria-label")) ?? ""];
      if ((await button.getAttribute("type")) !== "button" || texts.some((t) => SUBMIT_LIKE.test(t))) throw new ActionError("REFUSED");
      await button.click();
      const deadline = Date.now() + this.cfg.optionWaitMs;
      for (let polls = 1; (await page.locator(RESUME_INPUT_SELECTOR).count()) === 0; polls += 1) {
        if (polls >= STABLE_POLLS && Date.now() >= deadline) throw new ActionError("NOT_STUCK");
        await this.cfg.sleep(POLL_MS);
      }
    }, this.cfg.fieldTimeoutMs + this.cfg.optionWaitMs + POLL_SLACK_MS);
  }
}

/** The one Submit press of a form. Finding it is in submit-actors.ts. */
export interface SubmitControl {
  /** Single use: a second call is refused. */
  press(): Promise<void>;
}

const SUBMIT_CLICK_TIMEOUT_MS = 15_000;

export function singleUse(press: () => Promise<void>): SubmitControl {
  let used = false;
  return {
    press: async () => {
      if (used) throw new ActionError("REFUSED");
      used = true;
      await runTimed(press, SUBMIT_CLICK_TIMEOUT_MS);
    },
  };
}
