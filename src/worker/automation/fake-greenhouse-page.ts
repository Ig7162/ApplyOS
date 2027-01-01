import { blurCombobox, fieldShowsValue, RESUME_FILE_GROUP, RESUME_INPUT_SELECTOR, RESUME_REMOVE_SELECTOR, resolveOwnMenu, type ResolveMenuArg } from "./greenhouse/actions";
import { EMPLOYMENT_ADD_SELECTOR, tagEmploymentAdd } from "./greenhouse/employment";
import { APPLICATION_FORM_SELECTOR, APPLY_SELECTOR, enumerateFormFields, tagApplyControl, visibleChallenge, type RawField } from "./greenhouse/enumerate";
import { readHeldFile, readShownFileName } from "./resume-swap";
import { readFieldHelp } from "./field-help";
import { readFieldValues } from "./recheck";
import type { FileUpload, LocatorLike, PageLike } from "./types";

/** Test double for a Greenhouse page: records every action and models just enough field state. No Playwright. */
export interface FakeFieldSpec extends Omit<RawField, "filled" | "eeoSection"> {
  eeoSection?: boolean;
  /** The description under the question. */
  help?: string;
  /** A conditional question: on the page only once that combobox holds that choice. */
  shownAfter?: { selector: string; choice: string };
  /** fill/select/check silently does nothing (a field that refuses input). */
  refuseInput?: boolean;
  /** This one value is silently dropped. */
  rejects?: string;
  /** Every action on it never settles (to exercise the per-field timeout). */
  hang?: boolean;
  /** Every action on it throws an error that quotes the value (to prove errors are not forwarded). */
  throwWithValue?: boolean;
  initialValue?: string;
  /** For comboboxes: the options the menu shows once something is typed. */
  menu?: string[];
  /** The page reports this field as empty however it is filled (a value that never sticks); a human fill still counts. */
  alwaysLost?: boolean;
  /** react-select that does not expose aria-controls/aria-owns (forces the next ownership strategy). */
  noAriaControls?: boolean;
  /** No aria-activedescendant either is the default; set it to resolve through the active option's listbox. */
  activeDescendant?: boolean;
  /** The input's wrapper is not recognizable as its own (it also holds other comboboxes): the ancestor strategy cannot resolve it. */
  noContainer?: boolean;
  /** The input has id react-select-N-input and its options carry react-select-N-option-* ids (the instance strategy). */
  reactSelectInstance?: boolean;
  /** Async search: after a fill the menu is empty for `emptyPolls` probes, then shows `transient` for one probe, then the real `menu`. */
  asyncMenu?: { emptyPolls: number; transient: string[] };
  /**
   * The field's FULL real option list. Typing filters it like react-select does: case-insensitive SUBSTRING of the
   * label, punctuation included; no match shows "No options" (an empty menu with a notice). Overrides `menu`.
   */
  allOptions?: string[];
  /** The input's id (real Greenhouse: "school--0", "country", ...): drives react-select's option/listbox ids (instance strategy). */
  fieldId?: string;
  /** File inputs: the `.file-upload` group selector. Once a file is held the INPUT disappears and this group is listed as a filled field (as on real Greenhouse). */
  fileGroup?: string;
  /** The resume group: how many "Remove file" buttons it shows while holding a file (real Greenhouse: 1). */
  removeButtons?: number;
  /** A file input that takes the file but never ends up holding it (the page dropped it). */
  uploadDoesNotStick?: boolean;
  /** Clicking an option of this field does not make it show a value. */
  clickDoesNotStick?: boolean;
  /** The first N non-empty fills open an empty menu (an async search that has not answered yet); later fills show `menu`. */
  emptyFills?: number;
  /** Another field's open menu sits on top of this input: a click never lands while one is open. */
  coveredByOpenMenu?: boolean;
  /** The menu stays rendered even after its input loses focus (a stale menu). */
  ignoresBlur?: boolean;
  /** Real clock: the menu opens at once but lists nothing (still loading) for this long. */
  menuDelayMs?: number;
  /** Remote search: what the open menu shows on the Nth probe (from 1) after `query` was typed. Overrides the other menu options. */
  remoteMenu?: (query: string, poll: number) => { texts?: string[]; noOptions?: boolean; loading?: boolean };
}

/** One rendered option: its text and the field whose menu it belongs to (null: the phone-country list). */
interface MenuItem {
  text: string;
  owner: string | null;
}

export interface RecordedAction {
  type: "fill" | "selectOption" | "check" | "setInputFiles" | "click" | "press" | "open" | "type";
  selector: string;
  /** Option text for option clicks; file name for uploads; the key for press. Never a typed value. */
  detail?: string;
}

/** True for the selector the actor clicks an option through (the tag resolveOwnMenu puts on its own options). */
export const isOptionClickSelector = (sel: string): boolean => /^\[data-applyos-opt="\d+"\]$/.test(sel);

/** The always-present, hidden phone-country list real Greenhouse pages carry; a bare [role="option"] query matches it, :visible must not. */
export const HIDDEN_COUNTRY_OPTIONS: readonly string[] = ["Afghanistan+93", "Albania+355", "Algeria+213", "United States+1"];

export function createFakeGreenhousePage(specs: FakeFieldSpec[], init: { url?: string; /** The first read after the first fill finds all earlier-filled inputs wiped (React hydration). */ hydrationReset?: boolean; /** The 244-entry phone-country list is VISIBLE (open), as seen on the real form. */ phoneListVisible?: boolean } = {}) {
  let url = init.url ?? "https://job-boards.greenhouse.io/acme/jobs/1";
  const state = {
    formPresent: true,
    formAppearsAfterApply: false,
    applyControl: false,
    recaptchaFrame: false,
    challengeVisible: false,
    html: "<html><body>Apply to Acme</body></html>",
    /** The employment section's "Add another": the boxes the n-th press (from 1) brings. */
    addEmployment: null as null | ((press: number) => FakeFieldSpec[]),
    addPresses: 0,
  };
  const actions: RecordedAction[] = [];
  const values = new Map<string, string>(specs.map((s) => [s.selector, s.initialValue ?? ""]));
  const checked = new Set<string>();
  const files = new Map<string, FileUpload>();
  const comboChosen = new Set<string>();
  const lastPicked = new Map<string, string>();
  const humanSet = new Set<string>();
  let hydrationPending = init.hydrationReset ?? false;
  let lastTyped: string | null = null;
  // react-select menus: a field's menu opens when it is typed into and stays rendered (stale) until its own input is cleared.
  const openMenus = new Map<string, string[]>();
  let focused: string | null = null;
  const emptyFillCount = new Map<string, number>();
  const openedAt = new Map<string, number>();
  const searches = new Map<string, string>();
  const pollCounts = new Map<string, number>();
  /** The options resolveOwnMenu last tagged data-applyos-opt (index = tag). */
  let marked: MenuItem[] = [];
  const phoneItems = (): MenuItem[] => HIDDEN_COUNTRY_OPTIONS.map((text) => ({ text, owner: null }));

  const bySelector = (sel: string) => specs.find((s) => s.selector === sel);
  const byOptionSelector = (sel: string) => specs.find((s) => s.optionSelectors?.includes(sel));
  const isFilled = (s: FakeFieldSpec): boolean => {
    if (s.alwaysLost && !humanSet.has(s.selector)) return false;
    if (s.kind === "file") return files.has(s.selector);
    if (s.kind === "combobox") return comboChosen.has(s.selector);
    if (s.kind === "radio" || s.kind === "checkboxes") return (s.optionSelectors ?? []).some((o) => checked.has(o));
    if (s.kind === "checkbox") return checked.has(s.selector);
    return (values.get(s.selector) ?? "") !== "";
  };

  const isSearchField = (s: FakeFieldSpec): boolean => s.kind === "combobox" || (s.menu !== undefined && s.kind === "text");
  /** Options shown for a search: the full list filtered by substring; text suggestion fields show nothing until typed. */
  const menuFor = (s: FakeFieldSpec, q: string): string[] => {
    if (s.allOptions) return s.allOptions.filter((o) => o.toLowerCase().includes(q.toLowerCase()));
    if (q === "" && s.kind === "text") return [];
    return s.menu ?? [];
  };

  const guardedField = async (s: FakeFieldSpec, value: string) => {
    if (s.hang) await new Promise<never>(() => undefined);
    if (s.throwWithValue) throw new Error(`could not set ${s.selector} to ${value}`);
  };

  const fieldLocator = (s: FakeFieldSpec, selector: string): LocatorLike => ({
    count: async () => 1,
    // Like real react-select: fill() sets nothing the widget sees (no onInputChange): the menu stays closed.
    fill: async (v) => {
      actions.push({ type: "fill", selector });
      await guardedField(s, v);
      if (isSearchField(s)) return;
      if (!s.refuseInput && s.rejects !== v) values.set(s.selector, v);
    },
    // A real click on a combobox input opens its menu (no-op when already open).
    click: async () => {
      if (!isSearchField(s)) return void actions.push({ type: "click", selector });
      actions.push({ type: "open", selector });
      await guardedField(s, "");
      if (s.coveredByOpenMenu && [...openMenus.keys()].some((k) => k !== s.selector)) await new Promise<never>(() => undefined);
      focused = s.selector;
      if (!openMenus.has(s.selector)) {
        if (!openedAt.has(s.selector)) openedAt.set(s.selector, Date.now());
        pollCounts.delete(s.selector);
        openMenus.set(s.selector, menuFor(s, searches.get(s.selector) ?? ""));
      }
    },
    press: async (key) => {
      actions.push({ type: "press", selector, detail: key });
      await guardedField(s, "");
      if (!isSearchField(s)) return;
      if (key === "Backspace") {
        searches.set(s.selector, "");
        lastTyped = "";
        if (s.kind === "text") values.set(s.selector, "");
        if (openMenus.has(s.selector)) openMenus.set(s.selector, menuFor(s, ""));
      }
    },
    // Real key events: only an open menu reacts, filtering by the typed text.
    pressSequentially: async (v) => {
      actions.push({ type: "type", selector });
      await guardedField(s, v);
      if (!isSearchField(s)) return void values.set(s.selector, v);
      lastTyped = v;
      searches.set(s.selector, v);
      if (s.kind === "text") values.set(s.selector, v);
      if (!openMenus.has(s.selector)) return;
      pollCounts.delete(s.selector);
      const seen = (emptyFillCount.get(s.selector) ?? 0) + 1;
      emptyFillCount.set(s.selector, seen);
      openMenus.set(s.selector, seen <= (s.emptyFills ?? 0) ? [] : menuFor(s, v));
    },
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
      if (s.removeButtons && files.has(s.selector)) throw new Error("no file input while a file is attached");
      if (!s.uploadDoesNotStick) files.set(s.selector, f);
    },
    nth: () => fieldLocator(s, selector),
    allTextContents: async () => [],
    getAttribute: async () => null,
    locator: () => simple(0),
  });

  const optionLocator = (items: () => MenuItem[], index: number | null, selector: string): LocatorLike => ({
    count: async () => items().length,
    fill: async () => void actions.push({ type: "fill", selector }),
    press: async () => undefined,
    pressSequentially: async () => undefined,
    click: async () => {
      const item = index === null ? undefined : items()[index];
      actions.push({ type: "click", selector, detail: item?.text });
      if (item?.owner && !bySelector(item.owner)?.clickDoesNotStick) {
        comboChosen.add(item.owner);
        lastPicked.set(item.owner, item.text);
      }
    },
    inputValue: async () => "",
    isChecked: async () => false,
    selectOption: async () => undefined,
    check: async () => undefined,
    setInputFiles: async () => undefined,
    nth: (i) => optionLocator(items, i, selector),
    allTextContents: async () => items().map((i) => i.text),
    getAttribute: async () => null,
    locator: () => simple(0),
  });

  const simple = (count: number, onClick?: () => void, sel = ""): LocatorLike => ({
    count: async () => count,
    fill: async () => void actions.push({ type: "fill", selector: sel }),
    press: async () => undefined,
    pressSequentially: async () => undefined,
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
    getAttribute: async () => null,
    locator: () => simple(0),
  });

  /** Models resolveOwnMenu: only the field's OWN menu can come back, however many stale/phone menus are on screen. */
  const resolveFake = (arg: ResolveMenuArg) => {
    const s = bySelector(arg.inputSelector);
    const index = s ? specs.indexOf(s) + 1 : 0;
    const open = s ? openMenus.has(s.selector) : false;
    let menu: string[] = [];
    let noOptions = false;
    let loading = false;
    if (s && open) {
      const n = (pollCounts.get(s.selector) ?? 0) + 1;
      pollCounts.set(s.selector, n);
      const real = openMenus.get(s.selector) ?? [];
      const a = s.asyncMenu;
      menu = !a ? real : n <= a.emptyPolls ? [] : n === a.emptyPolls + 1 ? a.transient : real;
      // react-select shows "No options" only once nothing is loading any more; while an async search runs it shows "Loading...".
      noOptions = menu.length === 0 && s.allOptions !== undefined && (!a || n > a.emptyPolls + 1);
      if (s.menuDelayMs !== undefined && Date.now() - (openedAt.get(s.selector) ?? 0) < s.menuDelayMs) {
        menu = [];
        noOptions = false;
      }
      if (s.remoteMenu) {
        const shown = s.remoteMenu(searches.get(s.selector) ?? "", n);
        menu = shown.texts ?? [];
        noOptions = shown.noOptions ?? false;
        loading = shown.loading ?? false;
      }
    }
    let via: "controls" | "activedescendant" | "ancestor" | "instance" | "none" = "none";
    if (s && menu.length > 0) {
      if (!s.noAriaControls) via = "controls";
      else if (s.activeDescendant) via = "activedescendant";
      else if (!s.noContainer) via = "ancestor";
      else if (s.reactSelectInstance || s.fieldId) via = "instance";
    }
    marked = via === "none" || !s ? [] : menu.map((text) => ({ text, owner: s.selector }));
    return {
      texts: marked.map((m) => m.text),
      noOptions,
      loading,
      via,
      diag: {
        expanded: open ? "true" : "false",
        hasControls: !!s && !s.noAriaControls && open,
        hasActiveDesc: !!s?.activeDescendant,
        inputId: s?.fieldId ?? (s?.reactSelectInstance ? `react-select-${index}-input` : "other"),
        ancestorClasses: s?.noContainer ? ["css-1abc", "form-row"] : ["select__input-container", "select__value-container", "select__control"],
      },
    };
  };

  const resumeSpec = () => specs.find((s) => s.fileGroup === RESUME_FILE_GROUP);
  const removeCount = () => {
    const s = resumeSpec();
    return s && files.has(s.selector) ? (s.removeButtons ?? 0) : 0;
  };
  /** Clicking "Remove file" drops the file, which brings the input back. */
  const removeButton = (): LocatorLike => ({
    ...simple(removeCount(), () => void files.delete(resumeSpec()?.selector ?? ""), RESUME_REMOVE_SELECTOR),
    getAttribute: async (name) => (name === "type" ? "button" : name === "aria-label" ? "Remove file" : null),
  });

  const page: PageLike = {
    url: () => url,
    goto: async (u) => void (url = u),
    waitForLoadState: async () => undefined,
    content: async () => state.html,
    locator: (selector) => {
      if (selector === RESUME_REMOVE_SELECTOR) return removeButton();
      if (selector === RESUME_INPUT_SELECTOR) {
        const s = resumeSpec();
        return simple(s && !files.has(s.selector) ? 1 : 0, undefined, selector);
      }
      if (selector === APPLICATION_FORM_SELECTOR) return simple(state.formPresent ? 1 : 0);
      if (selector === EMPLOYMENT_ADD_SELECTOR) {
        return simple(state.addEmployment ? 1 : 0, () => void specs.push(...(state.addEmployment?.(++state.addPresses) ?? [])), selector);
      }
      if (selector === APPLY_SELECTOR) {
        return simple(state.applyControl ? 1 : 0, () => {
          if (state.formAppearsAfterApply) state.formPresent = true;
        }, selector);
      }
      const tagged = /^\[data-applyos-opt="(\d+)"\]$/.exec(selector);
      if (tagged) return optionLocator(() => marked, Number(tagged[1]), selector);
      if (selector === '[role="option"]') return optionLocator(() => [...phoneItems(), ...[...openMenus.keys()].flatMap((o) => (openMenus.get(o) ?? []).map((text) => ({ text, owner: o })))], null, selector); // unfiltered
      if (selector === 'iframe[src*="recaptcha"]') return simple(state.recaptchaFrame ? 1 : 0);
      const direct = bySelector(selector);
      if (direct) return fieldLocator(direct, selector);
      const viaOption = byOptionSelector(selector);
      if (viaOption) return fieldLocator(viaOption, selector);
      return simple(0, undefined, selector);
    },
    evaluate: (async (fn: unknown, arg: unknown) => {
      if (fn === enumerateFormFields) {
        if (hydrationPending && actions.some((a) => a.type === "fill")) {
          hydrationPending = false;
          for (const k of values.keys()) values.set(k, "");
          comboChosen.clear();
        }
        return specs.filter((s) => !s.shownAfter || (comboChosen.has(s.shownAfter.selector) && lastPicked.get(s.shownAfter.selector) === s.shownAfter.choice)).flatMap((s) => (s.kind === "file" && s.fileGroup && files.has(s.selector) ? [{
          selector: s.fileGroup, label: s.label, kind: "file", required: s.required, filled: true, eeoSection: false,
        }] : [{
          selector: s.selector, label: s.label, kind: s.kind, required: s.required, filled: isFilled(s), eeoSection: s.eeoSection ?? false,
          ...(s.multi ? { multi: true } : {}),
          ...(s.fileGroup ? { group: s.fileGroup } : {}),
          ...(s.options ? { options: s.options } : {}), ...(s.optionSelectors ? { optionSelectors: s.optionSelectors } : {}),
        }]));
      }
      if (fn === blurCombobox) {
        if (focused !== null && !bySelector(focused)?.ignoresBlur) openMenus.delete(focused);
        focused = null;
        return undefined;
      }
      if (fn === resolveOwnMenu) return resolveFake(arg as ResolveMenuArg);
      if (fn === fieldShowsValue) {
        const s = bySelector((arg as { inputSelector: string }).inputSelector);
        return s ? comboChosen.has(s.selector) || (values.get(s.selector) ?? "") !== "" : false;
      }
      if (fn === readFieldValues) {
        return (arg as { selectors: string[] }).selectors.map((selector) => {
          const spec = bySelector(selector);
          const held = spec && comboChosen.has(spec.selector) ? lastPicked.get(spec.selector) : values.get(selector);
          return held ? [held] : [];
        });
      }
      if (fn === readFieldHelp) return (arg as { selectors: string[] }).selectors.map((selector) => bySelector(selector)?.help ?? "");
      if (fn === tagApplyControl) return state.applyControl;
      if (fn === tagEmploymentAdd) return state.addEmployment !== null;
      if (fn === visibleChallenge) return state.challengeVisible;
      if (fn === readHeldFile) {
        const { selector } = arg as { selector: string };
        const held = bySelector(selector)?.removeButtons ? undefined : files.get(selector);
        return held ? { size: held.buffer.length } : null;
      }
      if (fn === readShownFileName) {
        const s = specs.find((x) => x.fileGroup === (arg as { group: string }).group);
        return (s && files.get(s.selector)?.name) ?? null;
      }
      return undefined;
    }) as PageLike["evaluate"],
  };

  return {
    page, state, actions, values, files, checked,
    /** What each combobox shows, by selector. */
    picked: lastPicked,
    setUrl: (u: string) => void (url = u),
    /** Simulates the human typing into a field. */
    humanFills: (selector: string, v = "x") => {
      humanSet.add(selector);
      const s = bySelector(selector);
      if (s?.kind === "combobox") comboChosen.add(selector);
      else values.set(selector, v);
    },
    lastTyped: () => lastTyped,
  };
}
