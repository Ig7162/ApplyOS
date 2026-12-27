import { z } from "zod";
import { installDom, type DomWindow } from "./dom";
import { datePattern, formatDate, parseDateValue, sameValue } from "@/domain/field-format";
import { ActionError } from "../greenhouse/actions";
import type { PageLike } from "../types";

/**
 * Date pickers, range sliders and star ratings, for GenericActor only. Each element is looked at right before it is
 * touched. No key presses, no drag events, never anything that could submit: a button inside a form that is not
 * type="button" is refused. The only clicks are a date field's own box, its calendar's previous / next month buttons and
 * day cells, and one star.
 */

const targetSchema = z.object({
  found: z.boolean(),
  tag: z.string().max(40),
  type: z.string().max(40),
  readonly: z.boolean(),
  unsafe: z.boolean(),
  placeholder: z.string().max(200),
  rating: z.boolean(),
  /** A masked date box that shows no format. */
  masked: z.boolean().optional(),
  selected: z.boolean(),
  min: z.string().max(40),
  max: z.string().max(40),
  step: z.string().max(40),
});

/** Self-contained; changes nothing. */
export function inspectWidgetTarget(arg: { selector: string }): unknown {
  const dom = (window as DomWindow).__applyosDom;
  const el = dom ? dom.first(arg.selector) : document.querySelector<HTMLElement>(arg.selector);
  const none = { found: false, tag: "", type: "", readonly: false, unsafe: true, placeholder: "", rating: false, selected: false, min: "", max: "", step: "" };
  if (!el) return none;
  const tag = el.tagName.toLowerCase();
  const type = tag === "input" || tag === "button" ? (el as HTMLInputElement).type : "";
  const submits = (type === "submit" && (el as HTMLButtonElement).form !== null) || type === "image" || type === "reset";
  const attr = (n: string) => el.getAttribute(n) || "";
  return {
    found: true,
    tag,
    type,
    readonly: (el as HTMLInputElement).readOnly === true,
    unsafe: submits || (dom ? dom.closest(el, "a[href]") : el.closest("a[href]")) !== null || (el as HTMLInputElement).disabled === true,
    placeholder: attr("placeholder").slice(0, 200),
    rating: /^\s*\d{1,2}\s*(((\/|out of)\s*\d{1,2}\s*)?stars?|out of\s*\d{1,2})\s*$/i.test(attr("aria-label")),
    masked: /^[_\s/.-]{6,}$/.test(attr("placeholder")) || attr("inputmode") === "numeric",
    selected:
      ["aria-pressed", "aria-checked", "aria-selected"].some((n) => attr(n) === "true") ||
      /(^|[\s_-])(selected|active|checked|filled)([\s_-]|$)/i.test(attr("class")),
    min: attr("min"),
    max: attr("max"),
    step: attr("step"),
  };
}

const calendarSchema = z.object({
  found: z.boolean(),
  year: z.number().int(),
  month: z.number().int(),
  prev: z.boolean(),
  next: z.boolean(),
  days: z.array(z.number().int().min(1).max(31)).max(31),
});

/** Self-contained. Finds the open calendar and marks its month buttons and this month's day cells. */
export function probeCalendar(): unknown {
  const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
  const dom = (window as DomWindow).__applyosDom;
  const find = (sel: string): Element[] => (dom ? dom.all(sel) : Array.from(document.querySelectorAll(sel)));
  for (const old of dom ? dom.every("[data-applyos-cal]") : find("[data-applyos-cal]")) old.removeAttribute("data-applyos-cal");
  const shown = (el: Element) => el.getClientRects().length > 0 && window.getComputedStyle(el).visibility !== "hidden";
  const attr = (el: Element, n: string) => el.getAttribute(n) || "";
  const safe = (el: Element) => {
    const b = el as HTMLButtonElement;
    if (b.disabled || attr(el, "aria-disabled") === "true") return false;
    if (el.tagName === "BUTTON" && b.form !== null && b.type !== "button") return false;
    const link = el.closest("a[href]");
    return link === null || attr(link, "href") === "#";
  };
  const boxes = find('[role="dialog"], [class*="datepicker" i], [class*="date-picker" i], [class*="calendar" i]').filter(shown);
  for (const box of boxes) {
    const title = new RegExp(`(${MONTHS.join("|")})\\s*,?\\s*(\\d{4})`, "i").exec(box.textContent || "");
    if (!title) continue;
    const month = MONTHS.indexOf((title[1] || "").toLowerCase()) + 1;
    const days = new Map<number, Element>();
    for (const cell of Array.from(box.querySelectorAll('button, [role="gridcell"], td, a[href="#"]'))) {
      const text = (cell.textContent || "").trim();
      if (!/^\d{1,2}$/.test(text) || cell.querySelector("button, a") || !shown(cell) || !safe(cell)) continue;
      const outside = `${attr(cell, "class")} ${attr(cell.parentElement || cell, "class")}`;
      if (/outside|other-?month|adjacent|muted|disabled|(^|[\s_-])(old|new)([\s_-]|$)/i.test(outside)) continue;
      const label = attr(cell, "aria-label").toLowerCase();
      // A label that names another month belongs to the grey days around this one.
      if (MONTHS.some((m, i) => i !== month - 1 && label.includes(m))) continue;
      const day = Number(text);
      if (day >= 1 && day <= 31 && !days.has(day)) days.set(day, cell);
    }
    if (days.size < 28) continue;
    const arrow = (re: RegExp) =>
      Array.from(box.querySelectorAll('button, [role="button"], a[href="#"]')).find(
        (b) => shown(b) && safe(b) && re.test(`${attr(b, "aria-label")} ${attr(b, "title")} ${attr(b, "class")}`),
      );
    const prev = arrow(/prev(ious)?([\s_-]*month)?\b|month[\s_-]*(prev|back)/i);
    const next = arrow(/next([\s_-]*month)?\b|month[\s_-]*(next|forward)/i);
    prev?.setAttribute("data-applyos-cal", "prev");
    next?.setAttribute("data-applyos-cal", "next");
    for (const [day, cell] of days) cell.setAttribute("data-applyos-cal", `d${day}`);
    return { found: true, year: Number(title[2]), month, prev: prev !== undefined, next: next !== undefined, days: Array.from(days.keys()) };
  }
  return { found: false, year: 0, month: 0, prev: false, next: false, days: [] };
}

/** A slider or star the actor set counts as answered on the next scan. */
export function markSet(arg: { selector: string }): void {
  const dom = (window as DomWindow).__applyosDom;
  (dom ? dom.first(arg.selector) : document.querySelector(arg.selector))?.setAttribute("data-applyos-set", "1");
}

export const MAX_CALENDAR_STEPS = 24;
const KEY_DELAY_MS = 60;

/** In-page. */
function blurActive(): void {
  const dom = (window as DomWindow).__applyosDom;
  const el = dom ? dom.active() : document.activeElement;
  if (el instanceof HTMLElement) el.blur();
}

/** In-page: tags the one dialog button in the date box's own wrapper (never one that could submit). */
function tagCalendarButton(arg: { selector: string }): boolean {
  const dom = (window as DomWindow).__applyosDom;
  const el = dom ? dom.first(arg.selector) : document.querySelector(arg.selector);
  for (let box = el?.parentElement, i = 0; box && i < 3; box = box.parentElement, i += 1) {
    if (box.querySelectorAll("input:not([type=hidden])").length > 1) return false;
    const buttons = Array.from(box.querySelectorAll('[aria-haspopup="dialog"]')).filter((b) => b.tagName !== "INPUT");
    if (buttons.length === 0) continue;
    const b = buttons[0] as HTMLButtonElement;
    if (buttons.length !== 1 || b.closest("a[href]") || (b.tagName === "BUTTON" && b.form !== null && b.type !== "button")) return false;
    b.setAttribute("data-applyos-cal", "open");
    return true;
  }
  return false;
}

async function look(page: PageLike, selector: string): Promise<z.infer<typeof targetSchema>> {
  await page.evaluate(installDom, undefined);
  const parsed = targetSchema.safeParse(await page.evaluate(inspectWidgetTarget, { selector }));
  if (!parsed.success) throw new ActionError("FAILED");
  if (!parsed.data.found || parsed.data.unsafe) throw new ActionError("REFUSED");
  return parsed.data;
}

/** Typed into the box in the shape it shows; else picked in its calendar, at most 24 months away. */
export async function pickDate(page: PageLike, selector: string, value: string, sleep: (ms: number) => Promise<void>): Promise<void> {
  const parts = parseDateValue(value);
  if (!parts) throw new ActionError("REFUSED");
  const t = await look(page, selector);
  if (t.tag !== "input") throw new ActionError("REFUSED");
  const input = page.locator(selector);
  if (t.type === "date") {
    const iso = formatDate(value, "YYYY-MM-DD");
    if (!iso) throw new ActionError("REFUSED");
    await input.fill(iso);
    if ((await input.inputValue()) !== iso) throw new ActionError("NOT_STUCK");
    return;
  }
  const pattern = datePattern(t.placeholder) ?? (t.masked ? "MM/DD/YYYY" : null);
  const written = pattern ? formatDate(value, pattern) : null;
  if (pattern && !written) throw new ActionError("REFUSED");
  // One way of writing that the driver refuses does not end the field: the next way is tried, and its error kept.
  let failed: unknown;
  const attempt = async (write: () => Promise<boolean>): Promise<boolean> => {
    try {
      return await write();
    } catch (e) {
      failed ??= e;
      return false;
    }
  };
  // Read only after the box lost focus: that is when some of them empty or rewrite what they hold.
  const held = async (wait: number): Promise<boolean> => {
    await page.evaluate(blurActive, undefined);
    await sleep(wait);
    return written !== null && sameValue(written, await input.inputValue());
  };
  if (written && !t.readonly) {
    const filled = await attempt(async () => {
      await input.fill(written);
      return held(150);
    });
    if (filled) return;
    // A masked box takes its digits one at a time, at a person's pace.
    const typed = await attempt(async () => {
      if (!input.pressSequentially) return false;
      await input.fill("");
      await input.pressSequentially(written, { delay: KEY_DELAY_MS });
      return held(150);
    });
    if (typed) return;
  }
  const { year, month, day } = parts;
  if (!month || !day) throw failed ?? new ActionError("REFUSED");
  try {
    await pickInCalendar(page, selector, { year, month, day }, written, sleep);
  } catch (e) {
    if (!written || t.readonly) throw e;
    // No calendar that can be walked: the typed date gets one more, slower, look.
    const late = await attempt(async () => {
      await input.fill(written);
      return held(600);
    });
    if (!late) throw failed ?? e;
  }
}

async function pickInCalendar(page: PageLike, selector: string, { year, month, day }: { year: string; month: string; day: string }, written: string | null, sleep: (ms: number) => Promise<void>): Promise<void> {
  const input = page.locator(selector);
  await input.click();
  for (let step = 0, waits = 0; step <= MAX_CALENDAR_STEPS; ) {
    const parsed = calendarSchema.safeParse(await page.evaluate(probeCalendar, undefined));
    if (!parsed.success) throw new ActionError("FAILED");
    const cal = parsed.data;
    if (!cal.found) {
      // The box itself opens nothing: the calendar button beside it may.
      if (waits === 3 && (await page.evaluate(tagCalendarButton, { selector })) === true) await page.locator('[data-applyos-cal="open"]').click();
      if ((waits += 1) > 6) throw new ActionError("NOT_STUCK");
      await sleep(150);
      continue;
    }
    const away = Number(year) * 12 + Number(month) - (cal.year * 12 + cal.month);
    if (away === 0) {
      if (!cal.days.includes(Number(day))) throw new ActionError("NO_OPTION");
      await page.locator(`[data-applyos-cal="d${Number(day)}"]`).click();
      await sleep(100);
      const got = await input.inputValue();
      const read = parseDateValue(got);
      const ok = written ? sameValue(written, got) : read ? read.year === year && read.month === month && read.day === day : got.includes(year);
      if (!ok) throw new ActionError("NOT_STUCK");
      return;
    }
    // Too far to walk: nothing is clicked at all.
    if (step === MAX_CALENDAR_STEPS || Math.abs(away) > MAX_CALENDAR_STEPS - step || !(away > 0 ? cal.next : cal.prev)) throw new ActionError("NO_OPTION");
    await page.locator(`[data-applyos-cal="${away > 0 ? "next" : "prev"}"]`).click();
    step += 1;
    await sleep(100);
  }
  throw new ActionError("NO_OPTION");
}

/** Playwright's fill() sets a range input directly; a value off its scale is the user's. */
export async function setRange(page: PageLike, selector: string, value: string): Promise<void> {
  const t = await look(page, selector);
  if (t.tag !== "input" || t.type !== "range") throw new ActionError("REFUSED");
  const n = Number(value.trim());
  const min = Number(t.min || 0);
  const max = Number(t.max || 100);
  const step = Number(t.step || 1);
  const off = (n - min) / step;
  if (value.trim() === "" || !Number.isFinite(n) || n < min || n > max || Math.abs(off - Math.round(off)) > 1e-6) throw new ActionError("NO_OPTION");
  const input = page.locator(selector);
  await input.fill(String(n));
  if (Number(await input.inputValue()) !== n) throw new ActionError("NOT_STUCK");
  await page.evaluate(markSet, { selector });
}

export async function clickStar(page: PageLike, selector: string): Promise<void> {
  const t = await look(page, selector);
  if (t.tag !== "button" || !t.rating) throw new ActionError("REFUSED");
  await page.locator(selector).click();
  if (!(await look(page, selector)).selected) throw new ActionError("NOT_STUCK");
  await page.evaluate(markSet, { selector });
}
