import { APPLICATION_FORM_SELECTOR, APPLY_SELECTOR, enumerateFormFields, tagApplyControl, visibleChallenge, type RawField } from "./greenhouse/enumerate";
import type { FileUpload, LocatorLike, PageLike } from "./types";

/** Test double for a Greenhouse page: records every action and models just enough field state. No Playwright. */
export interface FakeFieldSpec extends Omit<RawField, "filled" | "eeoSection"> {
  eeoSection?: boolean;
  /** fill/select/check silently does nothing (a field that refuses input). */
  refuseInput?: boolean;
  /** Every action on it never settles (to exercise the per-field timeout). */
  hang?: boolean;
  /** Every action on it throws an error that quotes the value (to prove errors are not forwarded). */
  throwWithValue?: boolean;
  initialValue?: string;
  /** For comboboxes: the options the menu shows once something is typed. */
  menu?: string[];
}

export interface RecordedAction {
  type: "fill" | "selectOption" | "check" | "setInputFiles" | "click" | "press";
  selector: string;
  /** Option text for option clicks; file name for uploads. Never a typed value. */
  detail?: string;
}

export function createFakeGreenhousePage(specs: FakeFieldSpec[], init: { url?: string } = {}) {
  let url = init.url ?? "https://job-boards.greenhouse.io/acme/jobs/1";
  const state = {
    formPresent: true,
    formAppearsAfterApply: false,
    applyControl: false,
    recaptchaFrame: false,
    challengeVisible: false,
    html: "<html><body>Apply to Acme</body></html>",
  };
  const actions: RecordedAction[] = [];
  const values = new Map<string, string>(specs.map((s) => [s.selector, s.initialValue ?? ""]));
  const checked = new Set<string>();
  const files = new Map<string, FileUpload>();
  const comboChosen = new Set<string>();
  let lastTyped: string | null = null;
  let openMenu: string[] = [];
  let openMenuField: string | null = null;

  const bySelector = (sel: string) => specs.find((s) => s.selector === sel);
  const byOptionSelector = (sel: string) => specs.find((s) => s.optionSelectors?.includes(sel));
  const isFilled = (s: FakeFieldSpec): boolean => {
    if (s.kind === "file") return files.has(s.selector);
    if (s.kind === "combobox") return comboChosen.has(s.selector);
    if (s.kind === "radio") return (s.optionSelectors ?? []).some((o) => checked.has(o));
    if (s.kind === "checkbox") return checked.has(s.selector);
    return (values.get(s.selector) ?? "") !== "";
  };

  const guardedField = async (s: FakeFieldSpec, value: string) => {
    if (s.hang) await new Promise<never>(() => undefined);
    if (s.throwWithValue) throw new Error(`could not set ${s.selector} to ${value}`);
  };

  const fieldLocator = (s: FakeFieldSpec, selector: string): LocatorLike => ({
    count: async () => 1,
    fill: async (v) => {
      actions.push({ type: "fill", selector });
      await guardedField(s, v);
      if (s.kind === "combobox") {
        lastTyped = v;
        openMenu = v === "" ? [] : (s.menu ?? []);
        openMenuField = v === "" ? null : s.selector;
        return;
      }
      if (!s.refuseInput) values.set(s.selector, v);
    },
    click: async () => void actions.push({ type: "click", selector }),
    inputValue: async () => values.get(s.selector) ?? "",
    isChecked: async () => checked.has(selector),
    selectOption: async (v) => {
      actions.push({ type: "selectOption", selector });
      await guardedField(s, v);
      if (!s.refuseInput) values.set(s.selector, v);
    },
    check: async () => {
      actions.push({ type: "check", selector });
      await guardedField(s, "");
      if (!s.refuseInput) checked.add(selector);
    },
    setInputFiles: async (f) => {
      actions.push({ type: "setInputFiles", selector, detail: f.name });
      await guardedField(s, "");
      files.set(s.selector, f);
    },
    nth: () => fieldLocator(s, selector),
    allTextContents: async () => [],
  });

  const optionLocator = (index: number | null): LocatorLike => ({
    count: async () => openMenu.length,
    fill: async () => void actions.push({ type: "fill", selector: '[role="option"]' }),
    click: async () => {
      actions.push({ type: "click", selector: '[role="option"]', detail: index === null ? undefined : openMenu[index] });
      if (index !== null && openMenuField) comboChosen.add(openMenuField);
    },
    inputValue: async () => "",
    isChecked: async () => false,
    selectOption: async () => undefined,
    check: async () => undefined,
    setInputFiles: async () => undefined,
    nth: (i) => optionLocator(i),
    allTextContents: async () => openMenu,
  });

  const simple = (count: number, onClick?: () => void, sel = ""): LocatorLike => ({
    count: async () => count,
    fill: async () => void actions.push({ type: "fill", selector: sel }),
    click: async () => {
      actions.push({ type: "click", selector: sel });
      onClick?.();
    },
    inputValue: async () => "",
    isChecked: async () => false,
    selectOption: async () => undefined,
    check: async () => undefined,
    setInputFiles: async () => undefined,
    nth: () => simple(count, onClick, sel),
    allTextContents: async () => [],
  });

  const page: PageLike = {
    url: () => url,
    goto: async (u) => void (url = u),
    waitForLoadState: async () => undefined,
    content: async () => state.html,
    locator: (selector) => {
      if (selector === APPLICATION_FORM_SELECTOR) return simple(state.formPresent ? 1 : 0);
      if (selector === APPLY_SELECTOR) {
        return simple(state.applyControl ? 1 : 0, () => {
          if (state.formAppearsAfterApply) state.formPresent = true;
        }, selector);
      }
      if (selector === '[role="option"]') return optionLocator(null);
      if (selector === 'iframe[src*="recaptcha"]') return simple(state.recaptchaFrame ? 1 : 0);
      const direct = bySelector(selector);
      if (direct) return fieldLocator(direct, selector);
      const viaOption = byOptionSelector(selector);
      if (viaOption) return fieldLocator(viaOption, selector);
      return simple(0, undefined, selector);
    },
    evaluate: (async (fn: unknown) => {
      if (fn === enumerateFormFields) {
        return specs.map((s) => ({
          selector: s.selector, label: s.label, kind: s.kind, required: s.required, filled: isFilled(s), eeoSection: s.eeoSection ?? false,
          ...(s.options ? { options: s.options } : {}), ...(s.optionSelectors ? { optionSelectors: s.optionSelectors } : {}),
        }));
      }
      if (fn === tagApplyControl) return state.applyControl;
      if (fn === visibleChallenge) return state.challengeVisible;
      return undefined;
    }) as PageLike["evaluate"],
  };

  return {
    page, state, actions, values, files, checked,
    setUrl: (u: string) => void (url = u),
    /** Simulates the human typing into a field. */
    humanFills: (selector: string, v = "x") => {
      const s = bySelector(selector);
      if (s?.kind === "combobox") comboChosen.add(selector);
      else values.set(selector, v);
    },
    lastTyped: () => lastTyped,
  };
}
