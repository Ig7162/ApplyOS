import { MAPPING_LABEL_MAX } from "@/domain/label-cap";
import { z } from "zod";
import { heldSchema, settleFilled } from "@/domain/empty-value";

/**
 * In-page functions for Lever apply pages. Each runs INSIDE the page (page.evaluate), so it must be self-contained: no
 * imports, no module closures, only browser globals. The worker re-validates every result with the schemas here.
 * Read-only apart from `data-applyos-*` marker attributes (none at all with `tag: false`).
 */

export const leverFieldSchema = z.object({
  selector: z.string().min(1).max(300),
  /** The control's `name` attribute: Lever's names are stable and drive the mapping. */
  name: z.string().max(200),
  label: z.string().max(MAPPING_LABEL_MAX),
  kind: z.enum(["text", "textarea", "email", "tel", "url", "select", "radio", "checkbox", "checkboxes", "file", "unknown"]),
  required: z.boolean(),
  /** For `location`: true only once a suggestion was chosen (hidden `selectedLocation`), whatever text is typed. */
  filled: z.boolean(),
  options: z.array(z.string().max(300)).max(10000).optional(),
  optionSelectors: z.array(z.string().min(1).max(300)).max(500).optional(),
  maxLength: z.number().int().positive().optional(),
  held: heldSchema.optional(),
  /** Added after the enumeration (field-help.ts). */
  help: z.string().max(2000).optional(),
}).transform(settleFilled);
export type LeverField = z.infer<typeof leverFieldSchema>;
export const leverFieldsSchema = z.array(leverFieldSchema).max(300);

export const LEVER_FORM_SELECTOR = 'input[name="resume"], input[name="name"]';

export function enumerateLeverFields(arg: { tag: boolean }): unknown[] {
  const anchor = document.querySelector('input[name="resume"]') || document.querySelector('input[name="name"]');
  if (!anchor) return [];
  const root: Element = anchor.closest("form") || document.body;

  const textOf = (el: Element | null): string => (el && el.textContent ? el.textContent.replace(/\s+/g, " ").trim() : "");
  const safe = (s: string): boolean => !/["\\\n]/.test(s);
  const unique = (sel: string): boolean => document.querySelectorAll(sel).length === 1;
  let counter = document.querySelectorAll("[data-applyos-field]").length;
  const selectorFor = (el: Element): string | null => {
    const tag = el.tagName.toLowerCase();
    const name = el.getAttribute("name") || "";
    // An answer written out in full can make a name and value too long to be used: the mark is used instead.
    const LONGEST = 300;
    if (name && safe(name)) {
      const byName = tag + '[name="' + name + '"]';
      if (byName.length <= LONGEST && unique(byName)) return byName;
      const value = el.getAttribute("value") || "";
      if (value && safe(value)) {
        const byValue = byName + '[value="' + value + '"]';
        if (byValue.length <= LONGEST && unique(byValue)) return byValue;
      }
    }
    const existing = el.getAttribute("data-applyos-field");
    if (existing) return '[data-applyos-field="' + existing + '"]';
    if (!arg.tag) return null;
    counter += 1;
    el.setAttribute("data-applyos-field", "l" + counter);
    return '[data-applyos-field="l' + counter + '"]';
  };

  const questionOf = (el: Element): Element | null => el.closest("li.application-question, .application-question");
  const questionLabel = (el: Element): string => {
    const q = questionOf(el);
    const lab = q ? q.querySelector(".application-label") : null;
    if (lab) return textOf(lab);
    const id = el.getAttribute("id");
    if (id && safe(id)) {
      const forLab = document.querySelector('label[for="' + id + '"]');
      if (forLab) return textOf(forLab);
    }
    const wrapping = el.closest("label");
    if (wrapping) return textOf(wrapping);
    return el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.getAttribute("name") || "";
  };
  const optionLabel = (el: Element): string => textOf(el.closest("label")) || el.getAttribute("value") || "";

  const out: unknown[] = [];
  const seen: string[] = [];
  const all = Array.prototype.slice.call(root.querySelectorAll("input, textarea, select")) as Element[];

  for (const el of all) {
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute("type") || "text").toLowerCase();
    const name = el.getAttribute("name") || "";
    if (tag === "input" && ["hidden", "submit", "button", "image", "reset", "password"].indexOf(type) >= 0) continue;
    if (/^(g-recaptcha|h-captcha)/i.test(name)) continue;
    const isFile = tag === "input" && type === "file";
    if (!isFile && el.getClientRects().length === 0) continue;

    let label = questionLabel(el);
    const question = questionOf(el);
    let required =
      (el as HTMLInputElement).required === true ||
      el.getAttribute("aria-required") === "true" ||
      /[*\u2731]/.test(label) ||
      (question !== null && question.querySelector(".application-label .required") !== null);
    let kind = "unknown";
    let filled = false;
    let options: string[] | undefined;
    let optionSelectors: string[] | undefined;
    let selector: string | null = null;
    let held: Record<string, unknown> | undefined;

    if (type === "radio" || type === "checkbox") {
      const group = (name ? all.filter((c) => c.getAttribute("name") === name && (c.getAttribute("type") || "").toLowerCase() === type) : [el]) as HTMLInputElement[];
      if (name) {
        if (seen.indexOf(name) >= 0) continue;
        seen.push(name);
      }
      filled = group.some((g) => g.checked);
      required = required || group.some((g) => g.required);
      if (type === "checkbox" && group.length === 1) {
        kind = "checkbox";
        selector = selectorFor(el);
      } else {
        const sels = group.map((g) => selectorFor(g));
        if (sels.some((s) => s === null)) continue;
        kind = type === "radio" ? "radio" : "checkboxes";
        options = group.map((g) => optionLabel(g).slice(0, 300));
        optionSelectors = sels as string[];
        selector = optionSelectors[0];
      }
    } else if (tag === "select") {
      const sel = el as HTMLSelectElement;
      const PLACEHOLDER = /^(click here|select\b|choose\b|please select|--)/i;
      const opts = Array.prototype.slice.call(sel.options) as HTMLOptionElement[];
      kind = "select";
      selector = selectorFor(el);
      options = opts.filter((o) => o.value !== "" && !PLACEHOLDER.test(textOf(o))).map((o) => textOf(o).slice(0, 300));
      const chosen = opts[sel.selectedIndex];
      filled = sel.value !== "" && chosen !== undefined && !PLACEHOLDER.test(textOf(chosen));
      if (chosen) held = { value: textOf(chosen).slice(0, 400), option: { emptyValue: chosen.value === "", disabled: chosen.disabled === true, first: sel.selectedIndex === 0, initial: chosen.defaultSelected } };
    } else {
      selector = selectorFor(el);
      if (tag === "textarea") kind = "textarea";
      else if (isFile) kind = "file";
      else if (type === "email" || type === "tel" || type === "url") kind = type;
      else if (["text", "number", "search"].indexOf(type) >= 0) kind = "text";
      if (isFile) {
        const shown = question ? textOf(question.querySelector(".filename, .resume-upload-success-filename")) : "";
        filled = ((el as HTMLInputElement).files || { length: 0 }).length > 0 || shown !== "";
      } else {
        const box = el as HTMLInputElement;
        filled = box.value.trim() !== "";
        const placeholders = ["placeholder", "data-placeholder", "aria-placeholder"].map((n) => (el.getAttribute(n) || "").slice(0, 200)).filter(Boolean);
        held = { value: box.value.slice(0, 400), placeholders, untouched: box.value === box.defaultValue };
      }
      const hidden = name === "location" ? (root.querySelector('input[name="selectedLocation"]') as HTMLInputElement | null) : null;
      if (hidden) {
        filled = hidden.value.trim() !== "";
        held = undefined; // the visible text does not decide
      }
    }

    // The disability form's own name and date are only needed once that question is answered, unless the box demands it.
    if (/^eeo\[disabilitySignature(Date)?\]$/.test(name) && !(el as HTMLInputElement).required && el.getAttribute("aria-required") !== "true") {
      const choice = root.querySelector('select[name="eeo[disability]"]') as HTMLSelectElement | null;
      const chosen = choice ? textOf(choice.options[choice.selectedIndex] || null) : "";
      if (choice && (choice.value === "" || /do ?n.?t (wish|want)|do not (wish|want)|decline|prefer not|choose not/i.test(chosen))) required = false;
    }

    if (selector === null) continue;
    label = label.slice(0, 2000); // MAPPING_LABEL_MAX
    const field: Record<string, unknown> = { selector, name: name.slice(0, 200), label, kind, required, filled };
    if (held) field.held = held;
    if (options) field.options = options.slice(0, 10000);
    const limit = Number(el.getAttribute("maxlength"));
    if ((kind === "text" || kind === "textarea") && Number.isInteger(limit) && limit > 0) field.maxLength = limit;
    if (optionSelectors) field.optionSelectors = optionSelectors.slice(0, 500);
    out.push(field);
  }
  return out;
}

export const controlInfoSchema = z.object({ found: z.boolean(), tag: z.string().max(40), type: z.string().max(40), inButton: z.boolean() });

/** What is about to be acted on, so the actor can refuse buttons and anything submit-typed. */
export function inspectControl(arg: { selector: string }): unknown {
  const el = document.querySelector(arg.selector);
  if (!el) return { found: false, tag: "", type: "", inButton: false };
  return {
    found: true,
    tag: el.tagName.toLowerCase().slice(0, 40),
    type: (el.getAttribute("type") || "").toLowerCase().slice(0, 40),
    inButton: el.closest("button, [type='submit'], [role='button']") !== null,
  };
}

export const suggestionsSchema = z.object({
  texts: z.array(z.string().max(300)).max(50),
  /** Every item is the same DOM node the previous probe tagged: the list was not re-rendered in between. */
  same: z.boolean(),
});

/** Visible location suggestions, each (re)tagged data-applyos-loc="<index>". */
export function probeLocationSuggestions(arg: { inputSelector: string }): unknown {
  const input = document.querySelector(arg.inputSelector);
  if (!input) return { texts: [], same: false };
  const ITEMS = ".dropdown-location, .dropdown-results > *, [role='option'], .pac-item";
  const visible = (el: Element): boolean => {
    if (el.getClientRects().length === 0) return false;
    const st = window.getComputedStyle(el);
    return st.display !== "none" && st.visibility !== "hidden";
  };
  const usable = (list: Element[]): Element[] =>
    list.filter((el) => visible(el) && !/no-results|loading/i.test(el.getAttribute("class") || "") && !list.some((o) => o !== el && el.contains(o)));
  const box = input.closest("li.application-question, .application-question") || input.parentElement;
  let items = usable(Array.from(box ? box.querySelectorAll(ITEMS) : []));
  if (items.length === 0) items = usable(Array.from(document.querySelectorAll(".dropdown-location, .pac-item")));
  const shown = items.slice(0, 50);
  const same = shown.length > 0 && shown.every((el, i) => el.getAttribute("data-applyos-loc") === String(i));
  for (const old of Array.from(document.querySelectorAll("[data-applyos-loc]"))) old.removeAttribute("data-applyos-loc");
  const texts = shown.map((el, i) => {
    el.setAttribute("data-applyos-loc", String(i));
    return (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 300);
  });
  return { texts, same };
}
