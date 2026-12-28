import { MAPPING_LABEL_MAX } from "@/domain/label-cap";
import { z } from "zod";
import { heldSchema, settleFilled } from "@/domain/empty-value";

/**
 * In-page field discovery for Ashby application forms (jobs.ashbyhq.com). The functions here run INSIDE the browser page
 * (via page.evaluate), so each must be fully self-contained: no imports, no closures over module scope, only browser
 * globals. Results are re-validated in the worker with Zod.
 *
 * Read-only apart from one thing: with `tag: true`, each question container, its control and its choices get
 * data-applyos-* attributes so they can be addressed later. Polling (`tag: false`) never touches the DOM.
 */

export const ashbyFieldSchema = z.object({
  /** Stable across re-reads: the question's label plus its occurrence number. */
  id: z.string().min(1).max(420),
  /** CSS selector of the question container ("untagged" for a container first seen by a read-only poll). */
  selector: z.string().min(1).max(300),
  label: z.string().max(MAPPING_LABEL_MAX),
  kind: z.enum(["text", "textarea", "email", "tel", "url", "date", "combobox", "yesno", "radio", "checkboxes", "checkbox", "file", "unknown"]),
  required: z.boolean(),
  options: z.array(z.string().max(300)).max(10000).optional(),
  filled: z.boolean(),
  eeoSection: z.boolean(),
  maxLength: z.number().int().positive().optional(),
  held: heldSchema.optional(),
  /** Added after the enumeration (field-help.ts). */
  help: z.string().max(2000).optional(),
}).transform(settleFilled);
export type AshbyField = z.infer<typeof ashbyFieldSchema>;
export const ashbyFieldsSchema = z.array(ashbyFieldSchema).max(300);

export const FIELD_ENTRY_SELECTOR = '[class*="fieldEntry"]';

/** Lists the questions of an Ashby application form. Self-contained: it runs in the page. */
export function enumerateAshbyFields(arg: { tag: boolean }): unknown[] {
  const ENTRY = '[class*="fieldEntry"]';
  const textOf = (el: Element | null): string => (el && el.textContent ? el.textContent.replace(/\s+/g, " ").trim() : "");
  const all = (root: Element | Document, sel: string): Element[] => Array.from(root.querySelectorAll(sel));
  const entries = all(document, ENTRY).filter((e) => e.querySelector(ENTRY) === null && e.closest('[class*="autofill" i]') === null);

  let next = 0;
  for (const e of all(document, "[data-applyos-ashby]")) next = Math.max(next, Number((e.getAttribute("data-applyos-ashby") || "e0").slice(1)) || 0);

  // What the box shows, for the worker to tell a real value from a prompt or a mask (domain/empty-value.ts).
  const heldOf = (el: Element): Record<string, unknown> => {
    const box = el as HTMLInputElement;
    const placeholders = ["placeholder", "data-placeholder", "aria-placeholder"].map((n) => (el.getAttribute(n) || "").slice(0, 200)).filter(Boolean);
    return { value: box.value.slice(0, 400), placeholders, untouched: box.value === box.defaultValue };
  };

  const seen: Record<string, number> = {};
  const out: unknown[] = [];
  for (const entry of entries) {
    const inputs = all(entry, "input") as HTMLInputElement[];
    const typeOf = (i: Element): string => (i.getAttribute("type") || "text").toLowerCase();
    const radios = inputs.filter((i) => typeOf(i) === "radio");
    const yesno = entry.querySelector('[class*="ashby-application-form-input-yesno"]');
    const boxes = yesno ? [] : inputs.filter((i) => typeOf(i) === "checkbox");
    // A phone box with a texting consent under it: the question is the number, the consent is its own.
    const telephone = inputs.find((i) => typeOf(i) === "tel");
    const rider = telephone ? (radios.length > 0 ? radios : boxes) : [];
    const choices = telephone ? [] : radios.length > 0 ? radios : boxes;

    // The question's own label: never an option's label (unless a lone checkbox has nothing else).
    const choiceIds = choices.map((c) => c.getAttribute("id")).filter(Boolean);
    const labels = all(entry, "label, legend");
    const heading =
      entry.querySelector('[class*="question-title"]') ??
      labels.find((l) => choiceIds.indexOf(l.getAttribute("for")) < 0) ??
      labels[0] ??
      null;
    const label = textOf(heading).slice(0, 2000); // MAPPING_LABEL_MAX

    const required =
      /required/i.test(heading?.getAttribute("class") || "") ||
      entry.querySelector('[class*="required" i]') !== null ||
      /\*/.test(label) ||
      inputs.concat(all(entry, "textarea") as HTMLInputElement[]).some((i) => i.required === true || i.getAttribute("aria-required") === "true");

    const file = inputs.find((i) => typeOf(i) === "file");
    const textarea = entry.querySelector("textarea") as HTMLTextAreaElement | null;
    const textInput = telephone ?? inputs.find((i) => ["text", "email", "tel", "url", "number", "search"].indexOf(typeOf(i)) >= 0);
    // An uploaded file is named in the entry ("resume.pdf"); a bare ".pdf" in help text does not count.
    const showsFileName = /[^\s.,/(]+\.(pdf|docx?)\b/i.test(textOf(entry));

    let kind = "unknown";
    let filled = false;
    let options: string[] | undefined;
    let control: Element | null = null;
    let choiceEls: Element[] = [];
    let held: Record<string, unknown> | undefined;

    if (yesno) {
      kind = "yesno";
      const buttons = all(yesno, "button[data-option]");
      options = buttons.map((b) => textOf(b).slice(0, 300));
      filled = buttons.some((b) => b.getAttribute("aria-pressed") === "true");
    } else if (file) {
      kind = "file";
      control = file;
      filled = (file.files?.length ?? 0) > 0 || showsFileName;
    } else if (choices.length > 0) {
      kind = radios.length > 0 ? "radio" : boxes.length > 1 ? "checkboxes" : "checkbox";
      choiceEls = choices;
      options = choices.map((c) => {
        const id = c.getAttribute("id");
        const own = id ? labels.find((l) => l.getAttribute("for") === id) : undefined;
        return (textOf(own ?? c.closest("label")) || c.getAttribute("value") || "").slice(0, 300);
      });
      filled = choices.some((c) => (c as HTMLInputElement).checked);
    } else if (textarea) {
      kind = "textarea";
      control = textarea;
      filled = textarea.value.trim() !== "";
      held = heldOf(textarea);
    } else if (textInput) {
      control = textInput;
      const value = textInput.value.trim();
      const type = typeOf(textInput);
      filled = value !== "";
      held = heldOf(textInput);
      if (textInput.getAttribute("role") === "combobox") {
        kind = "combobox";
        // Typed text with the menu still open is not a chosen suggestion.
        filled = filled && textInput.getAttribute("aria-expanded") !== "true";
      } else if (/pick date/i.test(textInput.getAttribute("placeholder") || "")) kind = "date";
      else if (type === "email" || type === "tel" || type === "url") kind = type;
      else kind = "text";
    } else if (/\b(resume|cv)\b/i.test(label) && showsFileName) {
      kind = "file";
      filled = true;
    }

    // A label runs to MAPPING_LABEL_MAX: the id made from it stays within the schema, or the whole form is unreadable.
    const base = label.toLowerCase().slice(0, 400) || "unlabelled";
    seen[base] = (seen[base] ?? 0) + 1;

    let key = entry.getAttribute("data-applyos-ashby");
    if (arg.tag) {
      if (!key) {
        next += 1;
        key = "e" + next;
        entry.setAttribute("data-applyos-ashby", key);
      }
      if (control) control.setAttribute("data-applyos-control", "1");
      choiceEls.forEach((c, i) => c.setAttribute("data-applyos-choice", String(i)));
    }

    const eeoSection = entry.closest('[class*="survey" i], [class*="eeoc" i], [class*="demographic" i]') !== null && !/pronoun/i.test(label);
    const field: Record<string, unknown> = {
      id: base + "#" + seen[base],
      selector: key ? '[data-applyos-ashby="' + key + '"]' : "untagged",
      label,
      kind,
      required,
      filled,
      eeoSection,
    };
    if (held) field.held = held;
    if (options) field.options = options.slice(0, 10000);
    const limit = Number(control?.getAttribute("maxlength"));
    if ((kind === "text" || kind === "textarea") && Number.isInteger(limit) && limit > 0) field.maxLength = limit;
    out.push(field);

    if (rider.length > 0) {
      const texts = rider.map((c) => {
        const id = c.getAttribute("id");
        const own = id ? labels.find((l) => l.getAttribute("for") === id) : undefined;
        return (textOf(own ?? c.closest("label")) || c.getAttribute("value") || "").slice(0, 300);
      });
      // The words around the choices: the nearest block holding all of them and not the number box.
      let block: Element | null = rider[0]!.parentElement;
      let said = "";
      while (block && block !== entry && !block.querySelector('input[type="tel"]')) {
        let words = textOf(block);
        for (const t of texts) words = words.split(t).join(" ");
        words = words.replace(/\s+/g, " ").trim();
        if (words.length > said.length) said = words;
        block = block.parentElement;
      }
      if (arg.tag) rider.forEach((c, i) => c.setAttribute("data-applyos-choice", String(i)));
      // Always named as a consent about texts, so no model is ever asked and only the saved texting answer can apply.
      const question = (said || (rider.length === 1 ? texts[0]! : "") || "Consent to text messages").slice(0, 2000);
      const name = /\b(consent|agree|sms|text messages?|texting)\b/i.test(question) ? question : "Consent to text messages: " + question;
      const key2 = name.toLowerCase().slice(0, 400);
      seen[key2] = (seen[key2] ?? 0) + 1;
      out.push({
        id: key2 + "#" + seen[key2],
        selector: field.selector,
        label: name,
        kind: rider === radios ? "radio" : rider.length > 1 ? "checkboxes" : "checkbox",
        required: rider.some((c) => (c as HTMLInputElement).required === true || c.getAttribute("aria-required") === "true"),
        options: texts,
        filled: rider.some((c) => (c as HTMLInputElement).checked),
        eeoSection,
      });
    }
  }
  return out;
}

/** Tags the visible suggestions of ONE combobox (via its aria-controls) and returns their texts. Self-contained. */
export function resolveLocationOptions(arg: { inputSelector: string }): unknown[] {
  for (const old of Array.from(document.querySelectorAll("[data-applyos-opt]"))) old.removeAttribute("data-applyos-opt");
  const input = document.querySelector(arg.inputSelector);
  if (!input || input.getAttribute("aria-expanded") !== "true") return [];
  // React ids contain colons (":r0:"), so they are looked up by id, never built into a CSS selector.
  const box = document.getElementById(input.getAttribute("aria-controls") || "");
  if (!box) return [];
  return Array.from(box.querySelectorAll('[role="option"]')).map((o, i) => {
    o.setAttribute("data-applyos-opt", String(i));
    return (o.textContent || "").replace(/\s+/g, " ").trim().slice(0, 400);
  });
}

/** True only when Ashby's success state is on screen. Read-only; runs in the page. */
export function ashbyConfirmation(): boolean {
  if (document.querySelector('[class*="application-form-success"]')) return true;
  // While the form is up, job-description wording must never read as a confirmation.
  if (document.querySelector('[class*="fieldEntry"]')) return false;
  return /application (was|has been) (successfully )?submitted|thank you for applying/i.test(document.body.innerText || "");
}
