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
  kind: z.enum(["text", "textarea", "email", "tel", "url", "date", "select", "combobox", "yesno", "radio", "checkboxes", "checkbox", "file", "unknown"]),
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

  // One entry may hold several questions. Each becomes a unit of its own: where it sits, what it is called, whether it
  // must be answered (undefined = read off the page as usual), and controls inside it that belong to another unit.
  interface Unit { root: Element; label?: string; required?: boolean; not?: Element }
  const unitsOf = (entry: Element): Unit[] => {
    // The phone box, with a Yes or No about text messages under it.
    const texting = entry.querySelector('[class*="texting-consent"]');
    if (texting && entry.querySelector('input[type="tel"]') && !texting.querySelector('input[type="tel"]') && texting.querySelector('input[type="radio"]')) {
      const asks = all(texting, "p").find((p) => p.closest("label") === null);
      return [{ root: entry, not: texting }, { root: texting, label: textOf(asks ?? null) || "Consent to receive text messages about your application" }];
    }
    // School, degree, field and dates in one block, repeated per school. Only the first is the user's latest.
    const school = entry.querySelector('[class*="input-education-entry"]');
    if (school && school.querySelector('label[for$="-school"]')) {
      const must = /required/i.test(entry.querySelector("label, legend")?.getAttribute("class") || "");
      return all(school, "label[for]").flatMap((lab): Unit[] => {
        const part = (lab.getAttribute("for") || "").split("-").pop() || "";
        const name = textOf(lab);
        const box = lab.parentElement;
        if (!box) return [];
        if (part === "startDate" || part === "endDate") {
          return (all(box, "select") as HTMLSelectElement[]).flatMap((s): Unit[] => {
            const first = s.options[0] ? textOf(s.options[0]) : "";
            const which = /month/i.test(first) ? "Month" : /year/i.test(first) ? "Year" : "";
            return which && s.parentElement ? [{ root: s.parentElement, label: name + " " + which, required: must }] : [];
          });
        }
        if (part === "isCurrent") return [{ root: lab, label: name, required: false }];
        return [{ root: box, label: name, required: must }];
      });
    }
    return [{ root: entry }];
  };

  const seen: Record<string, number> = {};
  const out: unknown[] = [];
  for (const unit of entries.flatMap(unitsOf)) {
    const entry = unit.root;
    const inputs = (all(entry, "input") as HTMLInputElement[]).filter((i) => !unit.not || !unit.not.contains(i));
    const typeOf = (i: Element): string => (i.getAttribute("type") || "text").toLowerCase();
    const radios = inputs.filter((i) => typeOf(i) === "radio");
    const yesno = entry.querySelector('[class*="ashby-application-form-input-yesno"]');
    const boxes = yesno ? [] : inputs.filter((i) => typeOf(i) === "checkbox");
    const choices = radios.length > 0 ? radios : boxes;

    // The question's own label: never an option's label (unless a lone checkbox has nothing else).
    const choiceIds = choices.map((c) => c.getAttribute("id")).filter(Boolean);
    const labels = all(entry, "label, legend");
    const heading =
      entry.querySelector('[class*="question-title"]') ??
      labels.find((l) => choiceIds.indexOf(l.getAttribute("for")) < 0) ??
      labels[0] ??
      null;
    const label = (unit.label ?? textOf(heading)).slice(0, 2000); // MAPPING_LABEL_MAX

    const required = unit.required ??
      (/required/i.test(heading?.getAttribute("class") || "") ||
      entry.querySelector('[class*="required" i]') !== null ||
      /\*/.test(label) ||
      inputs.concat(all(entry, "textarea") as HTMLInputElement[]).some((i) => i.required === true || i.getAttribute("aria-required") === "true"));

    const file = inputs.find((i) => typeOf(i) === "file");
    const textarea = entry.querySelector("textarea") as HTMLTextAreaElement | null;
    const dropdown = entry.querySelector("select") as HTMLSelectElement | null;
    const textInput = inputs.find((i) => ["text", "email", "tel", "url", "number", "search"].indexOf(typeOf(i)) >= 0);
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
      options = buttons.map((b) => textOf(b));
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
    } else if (dropdown) {
      kind = "select";
      control = dropdown;
      const opts = Array.from(dropdown.options);
      options = opts.filter((o) => o.value !== "").map((o) => textOf(o).slice(0, 300));
      filled = dropdown.value !== "";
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

    // Cut, so a question as long as a paragraph still gets an id; the number after it keeps two alike apart.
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
