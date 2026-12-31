import { MAPPING_LABEL_MAX } from "@/domain/label-cap";
import { z } from "zod";
import { heldSchema, settleFilled } from "@/domain/empty-value";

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
  label: z.string().max(MAPPING_LABEL_MAX),
  kind: z.enum(["text", "textarea", "email", "tel", "url", "select", "combobox", "checkbox", "checkboxes", "radio", "file", "unknown"]),
  required: z.boolean(),
  options: z.array(z.string().max(300)).max(10000).optional(),
  optionSelectors: z.array(z.string().min(1).max(300)).max(500).optional(),
  /** Does the field currently hold a value (text typed, option chosen, box ticked, file attached)? */
  filled: z.boolean(),
  /** Inside the EEO/demographic section: never touched. */
  eeoSection: z.boolean(),
  /** File fields: CSS selector of the `.file-upload` group (it outlives the input, which Greenhouse removes after an upload). */
  group: z.string().min(1).max(300).optional(),
  /** A react-select that takes several values (value container is "is-multi"). Absent = single. */
  multi: z.boolean().optional(),
  maxLength: z.number().int().positive().optional(),
  placeholder: z.string().max(100).optional(),
  held: heldSchema.optional(),
  /** Added after the enumeration (field-help.ts). */
  help: z.string().max(2000).optional(),
}).transform(settleFilled);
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

  // Marks from an earlier reading stay: a field that appeared since must not get one of them.
  let counter = 0;
  for (const marked of Array.from(document.querySelectorAll("[data-applyos-field]"))) counter = Math.max(counter, Number((marked.getAttribute("data-applyos-field") || "f0").slice(1)) || 0);
  /** What the worker accepts; anything longer gets a mark. */
  const LONGEST = 300;
  const selectorFor = (el: Element): string | null => {
    if (el.id) {
      const bySel = "#" + esc(el.id);
      if (bySel.length <= LONGEST && countMatches(bySel) === 1) return bySel;
    }
    const name = el.getAttribute("name");
    if (name) {
      const bySel = el.tagName.toLowerCase() + '[name="' + name.replace(/["\\]/g, "") + '"]';
      if (bySel.length <= LONGEST && countMatches(bySel) === 1) return bySel;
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

  // Greenhouse file inputs sit in a `.file-upload` group: the input's own <label> only says "Attach", the group's heading
  // ("Resume/CV*", "Cover Letter") names the question and carries the required marker.
  const fileGroup = (el: Element): Element | null => el.closest(".file-upload");
  const fileGroupHeading = (group: Element, input: Element): string => {
    const inputId = input.getAttribute("id") || "";
    // Real Affirm markup: the group's aria-labelledby (or #upload-label-<inputId>) names the heading element.
    const labelledBy = (group.getAttribute("aria-labelledby") || "").trim();
    const named = textOf(labelledBy ? document.getElementById(labelledBy) : null) || textOf(inputId ? document.getElementById("upload-label-" + inputId) : null);
    if (named) return named;
    const cands = Array.prototype.slice.call(
      group.querySelectorAll("label, legend, h1, h2, h3, h4, h5, h6, [role='heading'], [class*='label'], [class*='title'], [class*='heading']"),
    ) as Element[];
    for (const c of cands) {
      if (c.contains(input)) continue;
      if (inputId && c.getAttribute("for") === inputId) continue; // the "Attach" button
      const t = textOf(c);
      if (t && !/^attach$/i.test(t)) return t;
    }
    return "";
  };
  const fileGroupFilled = (group: Element): boolean => {
    if (group.querySelector("[class*='filename'], [class*='file-name'], [class*='uploaded']") !== null) return true;
    const shown = group.querySelector("p.body__secondary, p[class*='body__secondary']");
    return shown !== null && textOf(shown) !== "";
  };
  const groupSelectorFor = (group: Element): string | null => {
    const lb = (group.getAttribute("aria-labelledby") || "").replace(/["\\]/g, "");
    return lb ? '.file-upload[aria-labelledby="' + lb + '"]' : null;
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

  const comboboxIsMulti = (el: Element): boolean => {
    let up: Element | null = el.parentElement;
    for (let i = 0; i < 4 && up; i += 1) {
      if (/is-multi/.test(up.getAttribute("class") || "")) return true;
      up = up.parentElement;
    }
    return false;
  };

  // What the box shows, for the worker to tell a real value from a prompt or a mask (domain/empty-value.ts).
  const heldOf = (el: Element): Record<string, unknown> => {
    const box = el as HTMLInputElement;
    const placeholders = ["placeholder", "data-placeholder", "aria-placeholder"].map((n) => (el.getAttribute(n) || "").slice(0, 200)).filter(Boolean);
    return { value: box.value.slice(0, 400), placeholders, untouched: box.value === box.defaultValue };
  };

  const out: unknown[] = [];
  const seenRadioGroups: string[] = [];
  const seenBoxGroups: string[] = [];
  const elements = Array.prototype.slice.call(root.querySelectorAll("input, textarea, select")) as Element[];

  for (const el of elements) {
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute("type") || "text").toLowerCase();
    const name = el.getAttribute("name") || "";
    if (["hidden", "submit", "button", "image", "reset", "password"].indexOf(type) >= 0 && tag === "input") continue;
    if (/^(g-recaptcha|h-captcha)/i.test(name)) continue;
    // Greenhouse's emailed security code: never a field of ours (domain/security-code.ts).
    if (/^security-input-/i.test(el.id) || el.closest("#email-verification, .email-verification")) continue;

    const role = el.getAttribute("role");
    const isCombobox = role === "combobox" || el.getAttribute("aria-haspopup") === "listbox";
    const isFile = tag === "input" && type === "file";

    if (!isFile && !isVisible(el)) continue;
    // react-select renders a hidden, focus-less input only to carry the `required` flag.
    if (tag === "input" && !isCombobox && el.getAttribute("tabindex") === "-1" && window.getComputedStyle(el).opacity === "0") continue;

    const eeoSection = el.closest("#eeoc_fields, [id*='demographic' i], [id*='eeoc' i], [data-demographic]") !== null;
    const fileBox = isFile ? fileGroup(el) : null;
    const heading = fileBox ? fileGroupHeading(fileBox, el) : "";
    let label = rawLabel(el);
    if (isFile) {
      if (heading) label = heading;
      else if (/^attach$/i.test(label.trim()) || label.trim() === "") label = el.getAttribute("id") || el.getAttribute("name") || "";
    }
    const required =
      (el as HTMLInputElement).required === true ||
      el.getAttribute("aria-required") === "true" ||
      /\*/.test(label) ||
      (fileBox !== null && (fileBox.getAttribute("aria-required") === "true" || /\*/.test(textOf(fileBox)) || fileBox.querySelector("[class*='required'], [class*='asterisk']") !== null));

    let kind = "unknown";
    let options: string[] | undefined;
    let optionSelectors: string[] | undefined;
    let filled = false;
    let multi = false;
    let selector: string | null = null;
    let groupRequired = false;
    let held: Record<string, unknown> | undefined;

    // Several boxes under one name inside a <fieldset> with a <legend> are ONE "check all that apply" question.
    const boxSet = tag === "input" && type === "checkbox" && name ? el.closest("fieldset") : null;
    const legend = boxSet ? boxSet.querySelector("legend") : null;
    const boxes = legend
      ? (Array.prototype.slice.call(root.querySelectorAll('input[type="checkbox"]')).filter((c: Element) => c.getAttribute("name") === name) as HTMLInputElement[])
      : [];

    if (boxSet && boxes.length > 1) {
      if (seenBoxGroups.indexOf(name) >= 0) continue;
      seenBoxGroups.push(name);
      const sels = boxes.map((c) => selectorFor(c));
      if (sels.some((s) => s === null)) continue;
      kind = "checkboxes";
      label = textOf(legend);
      options = boxes.map((c) => optionLabel(c).slice(0, 300));
      optionSelectors = sels as string[];
      selector = optionSelectors[0];
      filled = boxes.some((c) => c.checked);
      groupRequired = /\*/.test(label) || boxSet.getAttribute("aria-required") === "true" || boxes.some((c) => c.required === true);
    } else if (isCombobox) {
      kind = "combobox";
      selector = selectorFor(el);
      filled = comboboxHasValue(el);
      multi = comboboxIsMulti(el);
    } else if (tag === "textarea") {
      kind = "textarea";
      selector = selectorFor(el);
      filled = (el as HTMLTextAreaElement).value.trim() !== "";
      held = heldOf(el);
    } else if (tag === "select") {
      kind = "select";
      selector = selectorFor(el);
      const sel = el as HTMLSelectElement;
      options = Array.prototype.slice
        .call(sel.options)
        .filter((o: HTMLOptionElement) => o.value !== "")
        .map((o: HTMLOptionElement) => (o.textContent || "").replace(/\s+/g, " ").trim().slice(0, 300));
      filled = sel.value !== "";
      const chosen = sel.options && sel.options[sel.selectedIndex];
      if (chosen) held = { value: (chosen.textContent || "").slice(0, 400), option: { emptyValue: chosen.value === "", disabled: chosen.disabled === true, first: sel.selectedIndex === 0, initial: chosen.defaultSelected } };
    } else if (isFile) {
      kind = "file";
      selector = selectorFor(el);
      filled = ((el as HTMLInputElement).files || { length: 0 }).length > 0 || (fileBox !== null && fileGroupFilled(fileBox));
    } else if (type === "radio") {
      if (name && seenRadioGroups.indexOf(name) >= 0) continue;
      if (name) seenRadioGroups.push(name);
      const group = (name
        ? Array.prototype.slice.call(root.querySelectorAll('input[type="radio"]')).filter((r: Element) => r.getAttribute("name") === name)
        : [el]) as HTMLInputElement[];
      const sels = group.map((r) => selectorFor(r));
      if (sels.some((s) => s === null)) continue;
      kind = "radio";
      options = group.map((r) => optionLabel(r).slice(0, 300));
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
      held = heldOf(el);
    } else if (type === "tel") {
      kind = "tel";
      selector = selectorFor(el);
      filled = (el as HTMLInputElement).value.trim() !== "";
      held = heldOf(el);
    } else if (type === "url") {
      kind = "url";
      selector = selectorFor(el);
      filled = (el as HTMLInputElement).value.trim() !== "";
      held = heldOf(el);
    } else if (["text", "number", "search"].indexOf(type) >= 0) {
      kind = "text";
      selector = selectorFor(el);
      filled = (el as HTMLInputElement).value.trim() !== "";
      held = heldOf(el);
    } else {
      kind = "unknown";
      selector = selectorFor(el);
    }

    if (selector === null) continue;
    const field: Record<string, unknown> = {
      selector,
      label: label.replace(/\s+/g, " ").trim().slice(0, 2000), // MAPPING_LABEL_MAX
      kind,
      required: required || groupRequired,
      filled,
      eeoSection,
    };
    if (held) field.held = held;
    if (multi) field.multi = true;
    const placeholder = (el.getAttribute("placeholder") || "").slice(0, 100);
    if (kind === "text" && placeholder) field.placeholder = placeholder;
    const limit = Number(el.getAttribute("maxlength"));
    if ((kind === "text" || kind === "textarea") && Number.isInteger(limit) && limit > 0) field.maxLength = limit;
    if (fileBox) {
      const gs = groupSelectorFor(fileBox);
      if (gs) field.group = gs;
    }
    if (options) field.options = options.slice(0, 10000);
    if (optionSelectors) field.optionSelectors = optionSelectors.slice(0, 500);
    out.push(field);
  }

  // After an upload Greenhouse REMOVES the file input: the `.file-upload` group stays, showing the file name. Such a group
  // is a filled file field in its own right, so it is never mistaken for a missing one and never re-uploaded.
  const groups = Array.prototype.slice.call(root.querySelectorAll(".file-upload[role='group'], .file-upload[aria-labelledby]")) as Element[];
  const seenGroups: string[] = [];
  for (const g of groups) {
    if (g.tagName.toLowerCase() === "input" || (g.getAttribute("class") || "").split(/\s+/).indexOf("file-upload") < 0) continue;
    if (g.querySelector('input[type="file"]')) continue; // still has its input: listed above
    const gs = groupSelectorFor(g);
    if (!gs || seenGroups.indexOf(gs) >= 0 || !fileGroupFilled(g)) continue;
    seenGroups.push(gs);
    const lb = (g.getAttribute("aria-labelledby") || "").trim();
    const heading = textOf(lb ? document.getElementById(lb) : null);
    out.push({
      selector: gs,
      label: heading.slice(0, 2000), // MAPPING_LABEL_MAX
      kind: "file",
      required: g.getAttribute("aria-required") === "true" || /\*/.test(heading),
      filled: true,
      eeoSection: false,
    });
  }
  return out;
}

/** Marks the page's "Apply" control (if any) so it can be clicked by selector. Self-contained: it runs in the page. */
export function tagApplyControl(): boolean {
  const all = Array.prototype.slice.call(document.querySelectorAll("a, button, [role='button']")) as HTMLElement[];
  // Company pages often render a second, hidden (mobile) copy of the button: visible ones are tried first.
  const shown = (el: HTMLElement) => el.getClientRects().length > 0;
  const candidates = all.filter(shown).concat(all.filter((el) => !shown(el)));
  for (const el of candidates) {
    if (el.closest("form")) continue;
    const text = (el.textContent || "").replace(/\s+/g, " ").trim();
    // "Apply now" (Stripe, lower-case n), "Apply Now", "Apply for this role" (Stripe), "Apply for this job/position".
    if (!/^(apply( now)?|apply for this (job|role|position))$/i.test(text)) continue;
    if (el.getAttribute("type") === "submit") continue;
    if (el.tagName.toLowerCase() === "a") {
      const href = el.getAttribute("href") || "";
      const sameDoc = href === "" || /^javascript:\s*(void\(0\))?;?$/i.test(href) || href.charAt(0) === "#" || (el as HTMLAnchorElement).href.indexOf(window.location.origin) === 0;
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
