import { z } from "zod";

/**
 * In-page field discovery for Greenhouse application forms. The functions here run INSIDE the browser page
 * (via page.evaluate), so each must be fully self-contained: no imports, no closures over module scope, only
 * browser globals. They return plain serializable data, which the worker re-validates with `rawFieldsSchema`.
 *
 * Read-only apart from one thing: with `tag: true`, a field that has neither a unique id nor a unique name gets a
 * `data-applyos-field` attribute so it can be addressed later. Polling (`tag: false`) never touches the DOM.
 */

export const rawFieldSchema = z.object({
  selector: z.string().min(1).max(300),
  label: z.string().max(400),
  kind: z.enum(["text", "textarea", "email", "tel", "url", "select", "combobox", "checkbox", "radio", "file", "unknown"]),
  required: z.boolean(),
  options: z.array(z.string().max(300)).max(500).optional(),
  optionSelectors: z.array(z.string().min(1).max(300)).max(500).optional(),
  /** Does the field currently hold a value (text typed, option chosen, box ticked, file attached)? */
  filled: z.boolean(),
  /** Inside the EEO/demographic section: never touched. */
  eeoSection: z.boolean(),
});
export type RawField = z.infer<typeof rawFieldSchema>;
export const rawFieldsSchema = z.array(rawFieldSchema).max(300);

export interface EnumerateArg {
  tag: boolean;
}

export const APPLICATION_FORM_SELECTOR = "form#application-form, form#application_form, #application_form";

/** Lists the fields of the Greenhouse application form. Self-contained: it runs in the page. */
export function enumerateFormFields(arg: EnumerateArg): unknown[] {
  const FORM_SELECTOR = "form#application-form, form#application_form, #application_form";
  const root = document.querySelector(FORM_SELECTOR);
  if (!root) return [];

  const textOf = (el: Element | null): string => (el && el.textContent ? el.textContent.replace(/\s+/g, " ").trim() : "");
  const esc = (s: string): string => (typeof CSS !== "undefined" && CSS.escape ? CSS.escape(s) : s.replace(/[^\w-]/g, "\\$&"));
  const countMatches = (sel: string): number => document.querySelectorAll(sel).length;

  let counter = 0;
  const selectorFor = (el: Element): string | null => {
    if (el.id) {
      const bySel = "#" + esc(el.id);
      if (countMatches(bySel) === 1) return bySel;
    }
    const name = el.getAttribute("name");
    if (name) {
      const bySel = el.tagName.toLowerCase() + '[name="' + name.replace(/["\\]/g, "") + '"]';
      if (countMatches(bySel) === 1) return bySel;
    }
    const existing = el.getAttribute("data-applyos-field");
    if (existing) return '[data-applyos-field="' + existing + '"]';
    if (arg.tag) {
      counter += 1;
      const value = "f" + counter;
      el.setAttribute("data-applyos-field", value);
      return '[data-applyos-field="' + value + '"]';
    }
    return null;
  };

  const isVisible = (el: Element): boolean => el.getClientRects().length > 0;

  const rawLabel = (el: Element): string => {
    const id = el.getAttribute("id");
    if (id) {
      const lab = document.querySelector('label[for="' + id.replace(/["\\]/g, "") + '"]');
      if (lab) return textOf(lab);
    }
    const labelledBy = el.getAttribute("aria-labelledby");
    if (labelledBy) {
      const joined = labelledBy
        .split(/\s+/)
        .map((i) => textOf(document.getElementById(i)))
        .filter((t) => t.length > 0)
        .join(" ");
      if (joined) return joined;
    }
    const aria = el.getAttribute("aria-label");
    if (aria) return aria.trim();
    const wrapping = el.closest("label");
    if (wrapping) return textOf(wrapping);
    const fieldset = el.closest("fieldset");
    if (fieldset) {
      const legend = fieldset.querySelector("legend");
      if (legend) return textOf(legend);
    }
    let up: Element | null = el.parentElement;
    for (let i = 0; i < 4 && up && up !== root; i += 1) {
      const lab = up.querySelector("label, legend, [class*='label']");
      if (lab && !lab.contains(el)) {
        const t = textOf(lab);
        if (t) return t;
      }
      up = up.parentElement;
    }
    return el.getAttribute("placeholder") || el.getAttribute("name") || el.getAttribute("id") || "";
  };

  const optionLabel = (el: Element): string => {
    const id = el.getAttribute("id");
    if (id) {
      const lab = document.querySelector('label[for="' + id.replace(/["\\]/g, "") + '"]');
      if (lab) return textOf(lab);
    }
    const wrapping = el.closest("label");
    if (wrapping) return textOf(wrapping);
    return el.getAttribute("value") || "";
  };

  const comboboxHasValue = (el: Element): boolean => {
    let up: Element | null = el.parentElement;
    for (let i = 0; i < 6 && up; i += 1) {
      if (up.querySelector("[class*='single-value'], [class*='singleValue'], [class*='multi-value'], [class*='multiValue']")) return true;
      up = up.parentElement;
    }
    return false;
  };

  const out: unknown[] = [];
  const seenRadioGroups: string[] = [];
  const elements = Array.prototype.slice.call(root.querySelectorAll("input, textarea, select")) as Element[];

  for (const el of elements) {
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute("type") || "text").toLowerCase();
    const name = el.getAttribute("name") || "";
    if (["hidden", "submit", "button", "image", "reset", "password"].indexOf(type) >= 0 && tag === "input") continue;
    if (/^(g-recaptcha|h-captcha)/i.test(name)) continue;

    const role = el.getAttribute("role");
    const isCombobox = role === "combobox" || el.getAttribute("aria-haspopup") === "listbox";
    const isFile = tag === "input" && type === "file";

    if (!isFile && !isVisible(el)) continue;
    // react-select renders a hidden, focus-less input only to carry the `required` flag.
    if (tag === "input" && !isCombobox && el.getAttribute("tabindex") === "-1" && window.getComputedStyle(el).opacity === "0") continue;

    const eeoSection = el.closest("#eeoc_fields, [id*='demographic' i], [id*='eeoc' i], [data-demographic]") !== null;
    const label = rawLabel(el);
    const required =
      (el as HTMLInputElement).required === true || el.getAttribute("aria-required") === "true" || /\*/.test(label);

    let kind = "unknown";
    let options: string[] | undefined;
    let optionSelectors: string[] | undefined;
    let filled = false;
    let selector: string | null = null;

    if (isCombobox) {
      kind = "combobox";
      selector = selectorFor(el);
      filled = comboboxHasValue(el);
    } else if (tag === "textarea") {
      kind = "textarea";
      selector = selectorFor(el);
      filled = (el as HTMLTextAreaElement).value.trim() !== "";
    } else if (tag === "select") {
      kind = "select";
      selector = selectorFor(el);
      const sel = el as HTMLSelectElement;
      options = Array.prototype.slice
        .call(sel.options)
        .filter((o: HTMLOptionElement) => o.value !== "")
        .map((o: HTMLOptionElement) => (o.textContent || "").replace(/\s+/g, " ").trim());
      filled = sel.value !== "";
    } else if (isFile) {
      kind = "file";
      selector = selectorFor(el);
      filled = ((el as HTMLInputElement).files || { length: 0 }).length > 0;
    } else if (type === "radio") {
      if (name && seenRadioGroups.indexOf(name) >= 0) continue;
      if (name) seenRadioGroups.push(name);
      const group = (name
        ? Array.prototype.slice.call(root.querySelectorAll('input[type="radio"]')).filter((r: Element) => r.getAttribute("name") === name)
        : [el]) as HTMLInputElement[];
      const sels = group.map((r) => selectorFor(r));
      if (sels.some((s) => s === null)) continue;
      kind = "radio";
      options = group.map((r) => optionLabel(r));
      optionSelectors = sels as string[];
      selector = optionSelectors[0];
      filled = group.some((r) => r.checked);
    } else if (type === "checkbox") {
      const sameName = name
        ? Array.prototype.slice.call(root.querySelectorAll('input[type="checkbox"]')).filter((c: Element) => c.getAttribute("name") === name).length
        : 1;
      kind = sameName > 1 ? "unknown" : "checkbox";
      selector = selectorFor(el);
      filled = (el as HTMLInputElement).checked;
    } else if (type === "email") {
      kind = "email";
      selector = selectorFor(el);
      filled = (el as HTMLInputElement).value.trim() !== "";
    } else if (type === "tel") {
      kind = "tel";
      selector = selectorFor(el);
      filled = (el as HTMLInputElement).value.trim() !== "";
    } else if (type === "url") {
      kind = "url";
      selector = selectorFor(el);
      filled = (el as HTMLInputElement).value.trim() !== "";
    } else if (["text", "number", "search"].indexOf(type) >= 0) {
      kind = "text";
      selector = selectorFor(el);
      filled = (el as HTMLInputElement).value.trim() !== "";
    } else {
      kind = "unknown";
      selector = selectorFor(el);
    }

    if (selector === null) continue;
    const field: Record<string, unknown> = {
      selector,
      label: label.replace(/\s+/g, " ").trim().slice(0, 400),
      kind,
      required,
      filled,
      eeoSection,
    };
    if (options) field.options = options.slice(0, 500);
    if (optionSelectors) field.optionSelectors = optionSelectors.slice(0, 500);
    out.push(field);
  }
  return out;
}

/** Marks the page's "Apply" control (if any) so it can be clicked by selector. Self-contained: it runs in the page. */
export function tagApplyControl(): boolean {
  const candidates = Array.prototype.slice.call(document.querySelectorAll("a, button, [role='button']")) as HTMLElement[];
  for (const el of candidates) {
    if (el.closest("form")) continue;
    const text = (el.textContent || "").replace(/\s+/g, " ").trim();
    if (text !== "Apply" && text !== "Apply for this job") continue;
    if (el.getAttribute("type") === "submit") continue;
    if (el.tagName.toLowerCase() === "a") {
      const href = el.getAttribute("href") || "";
      const sameDoc = href.charAt(0) === "#" || (el as HTMLAnchorElement).href.indexOf(window.location.origin) === 0;
      if (!sameDoc) continue;
    }
    el.setAttribute("data-applyos-apply", "1");
    return true;
  }
  return false;
}

/** True when a CAPTCHA challenge (not the invisible badge frame) is on screen. Read-only; runs in the page. */
export function visibleChallenge(): boolean {
  const frames = Array.prototype.slice.call(document.querySelectorAll("iframe")) as HTMLIFrameElement[];
  for (const f of frames) {
    const src = f.getAttribute("src") || "";
    if (!/recaptcha|hcaptcha|challenges\.cloudflare/i.test(src)) continue;
    if (/\/anchor|size=invisible/i.test(src)) continue;
    let el: HTMLElement | null = f;
    let shown = f.getClientRects().length > 0;
    for (let i = 0; i < 4 && el && shown; i += 1) {
      const st = window.getComputedStyle(el);
      if (st.visibility === "hidden" || st.display === "none" || st.opacity === "0") shown = false;
      el = el.parentElement;
    }
    if (shown) return true;
  }
  return false;
}

export const APPLY_SELECTOR = '[data-applyos-apply="1"]';
