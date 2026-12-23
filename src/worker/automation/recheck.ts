import type { RecheckField } from "@/domain/fill-recheck";
import { isEeoLabel } from "@/domain/form-field-mapping";
import type { PageLike } from "./types";

/**
 * In-page, read-only: what each field currently holds, for the review screen. Self-contained (runs in the page).
 * A selector may name the control itself or the question's container. Passwords are never read.
 */
export function readFieldValues(arg: { selectors: string[] }): string[][] {
  const text = (e: Element | null): string => (e?.textContent || "").replace(/\s+/g, " ").trim();
  const optionText = (i: HTMLInputElement): string => text(i.labels?.[0] ?? i.closest("label")) || i.value;
  const typed = 'input:not([type=hidden]):not([type=password]):not([type=radio]):not([type=checkbox]):not([type=submit]):not([type=button]), textarea, select';
  const chips = "[class*='single-value'], [class*='singleValue'], [class*='multi-value__label'], [class*='multiValueLabel']";

  const read = (el: Element): string[] => {
    if (el instanceof HTMLSelectElement) {
      return el.value === "" ? [] : Array.from(el.selectedOptions).map((o) => text(o));
    }
    if (el instanceof HTMLTextAreaElement) return [el.value];
    if (el instanceof HTMLInputElement) {
      if (el.type === "password") return [];
      if (el.type === "file") return Array.from(el.files ?? []).map((f) => f.name);
      if (el.type === "radio" || el.type === "checkbox") {
        const fieldset = el.closest("fieldset");
        const group = el.name
          ? Array.from(document.querySelectorAll<HTMLInputElement>("input")).filter((i) => i.type === el.type && i.name === el.name)
          : Array.from((fieldset ?? el.parentElement ?? document.body).querySelectorAll<HTMLInputElement>(`input[type="${el.type}"]`));
        return group.filter((i) => i.checked).map(optionText);
      }
      if (el.getAttribute("role") === "combobox") {
        for (let up = el.parentElement, i = 0; up && i < 6; up = up.parentElement, i += 1) {
          const shown = Array.from(up.querySelectorAll(chips)).map(text);
          if (shown.length > 0) return shown;
        }
      }
      return [el.value];
    }
    const pressed = Array.from(el.querySelectorAll('button[aria-pressed="true"]')).map(text);
    if (pressed.length > 0) return pressed;
    const checked = Array.from(el.querySelectorAll<HTMLInputElement>("input[type=radio], input[type=checkbox]")).filter((i) => i.checked);
    if (checked.length > 0) return checked.map(optionText);
    const inner = el.querySelector(typed);
    return inner ? read(inner) : [];
  };

  return arg.selectors.map((selector) => {
    const el = selector ? document.querySelector(selector) : null;
    return el ? read(el).filter((v) => v.trim() !== "") : [];
  });
}

export interface LocatedField {
  selector: string;
  label: string;
  kind: string;
  required: boolean;
  filled: boolean;
  eeoSection?: boolean;
  options?: readonly string[];
}

/** Adds current values to enumerated fields. EEO fields are not even read. */
export async function withValues(page: PageLike, fields: readonly LocatedField[]): Promise<RecheckField[]> {
  const eeo = fields.map((f) => f.eeoSection === true || isEeoLabel(f.label));
  // Selector "" reads nothing.
  const selectors = fields.map((f, i) => (f.filled && !eeo[i] ? f.selector : ""));
  const values = await page.evaluate(readFieldValues, { selectors });
  return fields.map((f, i) => {
    const value = Array.isArray(values) ? values[i] : undefined;
    return {
      label: f.label, kind: f.kind, required: f.required, filled: f.filled, eeo: eeo[i] ?? false,
      ...(f.options ? { options: f.options } : {}),
      ...(value && value.length > 0 ? { value: value.length === 1 ? value[0] : value } : {}),
    };
  });
}
