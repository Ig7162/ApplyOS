import { visibleChallenge } from "./greenhouse/enumerate";
import { readSelectOptions } from "./greenhouse/actions";
import { enumerateLeverFields, inspectControl, probeLocationSuggestions, type LeverField } from "./lever/enumerate";
import { readFieldHelp } from "./field-help";
import type { FileUpload, LocatorLike, PageLike } from "./types";

/**
 * Test double for a Lever apply page, mirroring the DOM of a real posting: fields by `name`, the async location dropdown
 * with its hidden `selectedLocation`, resume "auto-read" prefill, and the submit-typed buttons that must never be clicked.
 */
export interface LeverFieldSpec extends Omit<LeverField, "filled"> {
  initialValue?: string;
  /** This one value is silently dropped. */
  rejects?: string;
}

export interface FakeLeverOptions {
  /** Values the resume parser writes into inputs (by selector) after the upload. */
  prefill?: Record<string, string>;
  /** The same, but only once something else has been typed (a slow parser). */
  latePrefill?: Record<string, string>;
  /** Suggestions the location box offers once typed into; a function answers by the typed text. */
  suggestions?: string[] | ((typed: string) => string[]);
  /** Clicking a suggestion does not set the hidden input. */
  hiddenNeverSet?: boolean;
  /** What a select offers when read again right before writing, by selector (default: unreadable). */
  liveOptions?: Record<string, string[]>;
}

export const LOCATION = 'input[name="location"]';
export const HIDDEN = 'input[name="selectedLocation"]';
export const HOSTILE_BUTTONS: readonly string[] = ["button.cc-accept", "button.cc-deny", "#hcaptchaSubmitBtn"];

export function createFakeLeverPage(specs: LeverFieldSpec[], init: FakeLeverOptions = {}) {
  let url = "about:blank";
  const state = { html: "<html><body>Apply</body></html>", formPresent: true };
  const actions: { type: string; selector: string; detail?: string }[] = [];
  const values = new Map<string, string>(specs.map((s) => [s.selector, s.initialValue ?? ""]));
  const checked = new Set<string>();
  const files = new Map<string, FileUpload>();
  let typedLocation = false;
  let late = init.latePrefill;
  let hidden = "";

  const offered = (): string[] => (typeof init.suggestions === "function" ? init.suggestions(values.get(LOCATION) ?? "") : (init.suggestions ?? []));

  const specOf = (sel: string) => specs.find((s) => s.selector === sel || s.optionSelectors?.includes(sel));
  const isFilled = (s: LeverFieldSpec): boolean => {
    if (s.name === "location") return hidden !== "";
    if (s.kind === "file") return files.has(s.selector);
    if (s.optionSelectors) return s.optionSelectors.some((o) => checked.has(o));
    if (s.kind === "checkbox") return checked.has(s.selector);
    return (values.get(s.selector) ?? "") !== "";
  };
  const suggestionSelector = /^\[data-applyos-loc="(\d+)"\]$/;

  const locator = (selector: string): LocatorLike => ({
    count: async () => {
      if (selector === 'input[name="resume"], input[name="name"]') return state.formPresent ? 1 : 0;
      return specOf(selector) ? 1 : 0;
    },
    fill: async (v) => {
      actions.push({ type: "fill", selector });
      values.set(selector, specOf(selector)?.rejects === v ? "" : v);
      if (late) {
        for (const [k, value] of Object.entries(late)) values.set(k, value);
        late = undefined;
      }
    },
    click: async () => {
      actions.push({ type: "click", selector });
      const m = suggestionSelector.exec(selector);
      if (!m) return;
      const text = offered()[Number(m[1])] ?? "";
      values.set(LOCATION, text);
      if (!init.hiddenNeverSet) hidden = JSON.stringify({ name: text });
    },
    press: async (key) => void actions.push({ type: "press", selector, detail: key }),
    pressSequentially: async (v) => {
      actions.push({ type: "type", selector, detail: v });
      values.set(selector, v);
      if (selector === LOCATION) typedLocation = true;
    },
    inputValue: async () => (selector === HIDDEN ? hidden : (values.get(selector) ?? "")),
    isChecked: async () => checked.has(selector),
    selectOption: async (v) => {
      actions.push({ type: "selectOption", selector, detail: v });
      values.set(selector, v);
    },
    check: async () => {
      actions.push({ type: "check", selector });
      checked.add(selector);
    },
    setInputFiles: async (f) => {
      actions.push({ type: "setInputFiles", selector, detail: f.name });
      files.set(selector, f);
      for (const [k, v] of Object.entries(init.prefill ?? {})) values.set(k, v);
    },
    nth: () => locator(selector),
    allTextContents: async () => [],
    getAttribute: async () => null,
    locator: () => locator("none"),
  });

  const page: PageLike = {
    url: () => url,
    goto: async (u) => void (url = u),
    content: async () => state.html,
    waitForLoadState: async () => undefined,
    locator,
    evaluate: (async (fn: unknown, arg: unknown) => {
      if (fn === enumerateLeverFields) {
        return specs.map((s) => ({ ...s, filled: isFilled(s) }));
      }
      if (fn === inspectControl) {
        const { selector } = arg as { selector: string };
        if (HOSTILE_BUTTONS.includes(selector)) return { found: true, tag: "button", type: "submit", inButton: true };
        if (suggestionSelector.test(selector)) return { found: true, tag: "div", type: "", inButton: false };
        const s = specOf(selector);
        if (!s) return { found: false, tag: "", type: "", inButton: false };
        const tag = s.kind === "select" || s.kind === "textarea" ? s.kind : "input";
        return { found: true, tag, type: tag === "input" ? (s.kind === "checkboxes" ? "checkbox" : s.kind) : "", inButton: false };
      }
      if (fn === probeLocationSuggestions) return { texts: typedLocation ? offered() : [], same: typedLocation };
      if (fn === readSelectOptions) return init.liveOptions?.[(arg as { selector: string }).selector] ?? null;
      if (fn === readFieldHelp) return (arg as { selectors: string[] }).selectors.map((selector) => specOf(selector)?.help ?? "");
      if (fn === visibleChallenge) return false;
      return undefined;
    }) as PageLike["evaluate"],
  };

  return {
    page, state, actions, values, files, checked,
    hidden: () => hidden,
    setUrl: (u: string) => void (url = u),
    humanFills: (selector: string, v = "x") => void values.set(selector, v),
  };
}
