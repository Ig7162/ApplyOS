import type { RecheckField } from "@/domain/fill-recheck";
import { isEeoLabel } from "@/domain/form-field-mapping";
import { installDom, type DomWindow } from "./generic/dom";
import type { PageLike } from "./types";
import { steadyRead } from "./steady-read";

/**
 * In-page, read-only: what each field currently holds, for the review screen. Self-contained (runs in the page).
 * A selector may name the control itself or the question's container. Passwords are never read.
 */
export function readFieldValues(arg: { selectors: string[] }): string[][] {
  // The generic filler installs these (generic/dom.ts), to read through open shadow roots.
  const dom = (window as DomWindow).__applyosDom;
  const words = (n: Node): string => (n.nodeType === 3 ? n.textContent || "" : dom ? dom.nodes(n).map(words).join(" ") : n.textContent || "");
  const text = (e: Element | null): string => (e ? words(e) : "").replace(/\s+/g, " ").trim();
  const optionText = (i: HTMLInputElement): string => text(i.labels?.[0] ?? i.closest("label")) || i.value;
  const typed = 'input:not([type=hidden]):not([type=password]):not([type=radio]):not([type=checkbox]):not([type=submit]):not([type=button]), textarea, select';
  const chips = "[class*='single-value'], [class*='singleValue'], [class*='multi-value__label'], [class*='multiValueLabel']";

  const read = (el: Element): string[] => {
    // Workday widgets: the dropdown's button text, a prompt's chosen pills, a date's spinbuttons.
    if (el instanceof HTMLButtonElement && el.getAttribute("aria-haspopup") === "listbox") {
      return /^(select|choose)( one)?$/i.test(text(el)) ? [] : [text(el)];
    }
    if (el.matches('[data-automation-id^="dateSection"]')) {
      const wrapper = el.closest('[data-automation-id="dateInputWrapper"]') ?? el.parentElement ?? el;
      return [Array.from(wrapper.querySelectorAll<HTMLInputElement>('input[data-automation-id^="dateSection"]')).map((i) => i.value).join("/")];
    }
    const prompt = el.closest('[data-automation-id="multiSelectContainer"], [data-automation-id="multiselectInputContainer"]');
    if (prompt) {
      const box = el.closest('[data-automation-id^="formField"]') ?? prompt;
      return Array.from(box.querySelectorAll('[data-automation-id="selectedItem"]')).map((p) => text(p.querySelector('[data-automation-id="promptOption"]') ?? p));
    }
    // A button or ARIA radio standing for one choice of a group: what is chosen is said by the group.
    if (el.matches('[role="radio"]') || (el instanceof HTMLButtonElement && (el.hasAttribute("aria-pressed") || /^(yes|no)$/i.test(text(el))))) {
      const holder = el.closest('[role="radiogroup"]') ?? el.parentElement ?? el;
      const on = (c: Element) =>
        ["aria-checked", "aria-pressed", "aria-selected", "data-selected"].some((n) => c.getAttribute(n) === "true") || /(^|[\s_-])(selected|active|checked)([\s_-]|$)/i.test(c.getAttribute("class") || "");
      return Array.from(holder.querySelectorAll('button, [role="radio"]')).filter(on).map((c) => text(c) || c.getAttribute("aria-label") || "");
    }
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
          ? ((dom ? dom.all("input") : Array.from(document.querySelectorAll("input"))) as HTMLInputElement[]).filter((i) => i.type === el.type && i.name === el.name)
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
    const el = !selector ? null : dom ? dom.first(selector) : document.querySelector(selector);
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
  return steadyRead(page, async () => {
    const eeo = fields.map((f) => f.eeoSection === true || isEeoLabel(f.label));
    // Selector "" reads nothing.
    const selectors = fields.map((f, i) => (f.filled && !eeo[i] ? f.selector : ""));
    await page.evaluate(installDom, undefined);
    const values = await page.evaluate(readFieldValues, { selectors });
    return fields.map((f, i) => {
      const value = Array.isArray(values) ? values[i] : undefined;
      return {
        label: f.label, kind: f.kind, required: f.required, filled: f.filled, eeo: eeo[i] ?? false,
        ...(f.options ? { options: f.options } : {}),
        ...(value && value.length > 0 ? { value: value.length === 1 ? value[0] : value } : {}),
      };
    });
  });
}
