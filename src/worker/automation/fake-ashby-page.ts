import { readFieldHelp } from "./field-help";
import { installDom } from "./generic/dom";
import { readFieldValues } from "./recheck";
import type { FileUpload, LocatorLike, PageLike } from "./types";

/**
 * Test double for an Ashby application page: a tiny DOM (only what the adapter's selectors need) mirroring the markup
 * seen on a real Notion application, so the REAL in-page functions and actor run against it. No Playwright, no jsdom.
 * It records every action together with the target element's `type` attribute.
 */

export class FakeEl {
  readonly attrs: Record<string, string>;
  readonly children: FakeEl[] = [];
  parentElement: FakeEl | null = null;
  value = "";
  checked = false;
  required = false;
  files: FileUpload[] = [];
  /** A combobox with a list of its own: opens on click, narrowed by what is typed. */
  choices?: readonly string[];

  constructor(
    readonly tagName: string,
    attrs: Record<string, string> = {},
    kids: Array<FakeEl | string> = [],
    public ownText = "",
  ) {
    this.attrs = { ...attrs };
    for (const k of kids) {
      if (typeof k === "string") this.ownText += k;
      else this.append(k);
    }
  }
  append(k: FakeEl): void {
    k.parentElement = this;
    this.children.push(k);
  }
  remove(): void {
    const p = this.parentElement;
    if (p) p.children.splice(p.children.indexOf(this), 1);
    this.parentElement = null;
  }
  get textContent(): string {
    return this.ownText + this.children.map((c) => c.textContent).join(" ");
  }
  get innerText(): string {
    return this.textContent;
  }
  getAttribute(n: string): string | null {
    return this.attrs[n] ?? null;
  }
  setAttribute(n: string, v: string): void {
    this.attrs[n] = v;
  }
  removeAttribute(n: string): void {
    delete this.attrs[n];
  }
  descendants(): FakeEl[] {
    return this.children.flatMap((c) => [c, ...c.descendants()]);
  }
  private matchesCompound(compound: string): boolean {
    const parts = compound.match(/^[a-z0-9]+|\.[\w-]+|\[[^\]]+\]/gi) ?? [];
    if (parts.join("") !== compound) throw new Error(`fake DOM: unsupported selector ${compound}`);
    return parts.every((p) => {
      if (p.startsWith(".")) return (this.attrs.class ?? "").split(/\s+/).includes(p.slice(1));
      if (!p.startsWith("[")) return this.tagName === p.toUpperCase();
      const m = /^\[([\w-]+)(?:(\*?=)"([^"]*)"( i)?)?\]$/.exec(p);
      if (!m) throw new Error(`fake DOM: unsupported attribute selector ${p}`);
      const [, name = "", op, want = "", ci] = m;
      const got = this.attrs[name];
      if (got === undefined) return false;
      if (!op) return true;
      const [g, w] = ci ? [got.toLowerCase(), want.toLowerCase()] : [got, want];
      return op === "=" ? g === w : g.includes(w);
    });
  }
  matches(selector: string): boolean {
    return selector.split(",").some((alt) => {
      const chain = alt.trim().match(/(?:\[[^\]]*\]|[^\s[])+/g) ?? [];
      if (!this.matchesCompound(chain[chain.length - 1] ?? "")) return false;
      let up = this.parentElement;
      for (let i = chain.length - 2; i >= 0; i--) {
        while (up && !up.matchesCompound(chain[i] ?? "")) up = up.parentElement;
        if (!up) return false;
        up = up.parentElement;
      }
      return true;
    });
  }
  querySelectorAll(selector: string): FakeEl[] {
    return this.descendants().filter((e) => e.matches(selector));
  }
  querySelector(selector: string): FakeEl | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  closest(selector: string): FakeEl | null {
    return this.matches(selector) ? this : (this.parentElement?.closest(selector) ?? null);
  }
}

export const h = (tag: string, attrs: Record<string, string> = {}, ...kids: Array<FakeEl | string>): FakeEl =>
  new FakeEl(tag.toUpperCase(), attrs, kids);

// ---------- Ashby markup ----------

let ids = 0;
const nextId = () => `_${(ids += 1)}-uuid`;

export function entry(question: string, required: boolean, ...body: FakeEl[]): FakeEl {
  const title = h("label", { class: `_heading_101 ${required ? "_required_102 " : ""}ashby-application-form-question-title` }, question);
  return h("div", { class: "_fieldEntry_103 ashby-application-form-field-entry" }, title, ...body);
}

export const textField = (q: string, required: boolean, attrs: Record<string, string> = {}): FakeEl =>
  entry(q, required, h("input", { type: "text", ...attrs }));
export const essay = (q: string, required: boolean): FakeEl => entry(q, required, h("textarea", { placeholder: "Type here..." }));

export const yesNoField = (q: string, required = true): FakeEl =>
  entry(
    q,
    required,
    h(
      "div",
      { role: "group", class: "_container_104 ashby-application-form-input-yesno" },
      h("button", { type: "button", "data-option": "yes", "aria-pressed": "false" }, "Yes"),
      h("button", { type: "button", "data-option": "no", "aria-pressed": "false" }, "No"),
      h("input", { type: "checkbox", tabindex: "-1" }),
    ),
  );

const choiceRows = (type: "radio" | "checkbox", options: string[]): FakeEl[] => {
  const name = nextId();
  return options.map((o) => {
    const id = `${name}-labeled-${nextId()}`;
    return h("div", { class: "_option_105" }, h("span", {}, h("input", { type, id, name })), h("label", { for: id }, o));
  });
};
export const radioField = (q: string, options: string[], required = true): FakeEl => entry(q, required, ...choiceRows("radio", options));
export const checkboxField = (q: string, options: string[], required = false): FakeEl => entry(q, required, ...choiceRows("checkbox", options));

export const resumeField = (): FakeEl =>
  entry("Resume", true, h("input", { type: "file" }), h("button", { type: "submit" }, "Upload File"), h("p", {}, "Accepted: .pdf, .docx"));

export const locationField = (q = "Current Location", required = true): FakeEl =>
  textField(q, required, { role: "combobox", "aria-autocomplete": "list", "aria-expanded": "false", placeholder: "Start typing..." });

// ---------- the page ----------

export interface FakeAction {
  type: "fill" | "click" | "check" | "setInputFiles" | "press" | "type";
  tag: string;
  /** The target's `type` attribute at the time of the action (null: none). */
  elType: string | null;
  text: string;
}

export interface FakeAshbyOptions {
  /** A function answers by the typed text. */
  suggestions?: string[] | ((typed: string) => string[]);
  /** Suggestions are filtered by the typed text (a curated list); without it they all show for any text. */
  filterSuggestions?: boolean;
  /** A Yes/No button that ignores clicks. */
  /** Values a box silently drops. */
  rejects?: (value: string) => boolean;
  deadButtons?: boolean;
  /** The upload replaces the input with the file name (as a re-rendering page would). */
  replaceFileInput?: boolean;
  uploadDoesNotStick?: boolean;
}

export function createFakeAshbyPage(fields: FakeEl[], opts: FakeAshbyOptions = {}) {
  const submit = h("button", { type: "submit", class: "ashby-application-form-submit-button" }, "Submit Application");
  const listbox = h("div", { id: ":r0:", role: "listbox" });
  const body = h(
    "body",
    {},
    h("div", { role: "tab" }, "Overview"),
    h("div", { role: "tab" }, "Application"),
    h("div", { class: "_autofill_106" }, h("input", { type: "file" }), h("button", { type: "submit" }, "Upload File")),
    h("form", {}, ...fields, submit),
    listbox,
  );
  const document = {
    body,
    querySelector: (s: string) => body.querySelector(s),
    querySelectorAll: (s: string) => body.querySelectorAll(s),
    getElementById: (id: string) => body.descendants().find((e) => e.attrs.id === id) ?? null,
  };
  const actions: FakeAction[] = [];
  const visited: string[] = [];
  const record = (type: FakeAction["type"], e: FakeEl) => actions.push({ type, tag: e.tagName, elType: e.getAttribute("type"), text: e.textContent.trim() });
  let url = "about:blank";
  /** The combobox whose suggestions are showing. */
  let menuOf: FakeEl | null = null;

  const openMenu = (input: FakeEl) => {
    for (const c of [...listbox.children]) c.remove();
    const city = input.value.split(",")[0]?.toLowerCase() ?? "";
    const offered = typeof opts.suggestions === "function" ? opts.suggestions(input.value) : (opts.suggestions ?? []);
    const all = city === "" ? [] : offered;
    menuOf = input;
    const typed = input.value.toLowerCase();
    const hits = input.choices ? input.choices.filter((s) => s.toLowerCase().includes(typed)) : opts.filterSuggestions ? all.filter((s) => s.toLowerCase().includes(input.value.toLowerCase())) : all;
    input.setAttribute("aria-expanded", hits.length > 0 ? "true" : "false");
    input.setAttribute("aria-controls", ":r0:");
    hits.forEach((text, i) => listbox.append(h("div", { id: `:r${i + 3}:`, role: "option" }, text)));
  };

  const click = (e: FakeEl) => {
    record("click", e);
    const group = e.closest('div[role="group"]');
    if (group && e.getAttribute("data-option") && !opts.deadButtons) {
      for (const b of group.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b === e));
    }
    if (e.getAttribute("role") === "option") {
      const input = menuOf ?? body.querySelector('input[role="combobox"]');
      if (input) {
        input.value = e.textContent.trim();
        input.setAttribute("aria-expanded", "false");
      }
    }
    if (e.choices && e.value === "") openMenu(e);
    if (e === submit) {
      for (const c of [...body.children]) c.remove();
      body.append(h("div", { class: "ashby-application-form-success-container" }, "Your application was successfully submitted."));
    }
  };

  const locator = (selector: string): LocatorLike => {
    const all = () => body.querySelectorAll(selector);
    const one = (): FakeEl => {
      const found = all();
      if (found.length !== 1 || !found[0]) throw new Error(`strict mode: ${found.length} elements`);
      return found[0];
    };
    let selected = false;
    return {
      count: async () => all().length,
      getAttribute: async (n) => one().getAttribute(n),
      inputValue: async () => one().value,
      isChecked: async () => one().checked,
      fill: async (v) => {
        record("fill", one());
        one().value = opts.rejects?.(v) ? "" : v;
      },
      click: async () => click(one()),
      press: async (key) => {
        record("press", one());
        if (key === "ControlOrMeta+a") selected = true;
        else if (key === "Backspace" && selected) {
          one().value = "";
          openMenu(one());
        }
      },
      pressSequentially: async (t) => {
        record("type", one());
        one().value += t;
        openMenu(one());
      },
      check: async () => {
        const e = one();
        record("check", e);
        if (e.getAttribute("type") === "radio") for (const r of body.querySelectorAll('input[type="radio"]')) if (r.attrs.name === e.attrs.name) r.checked = false;
        e.checked = true;
      },
      setInputFiles: async (file) => {
        const e = one();
        record("setInputFiles", e);
        if (opts.uploadDoesNotStick) return;
        e.files = [file];
        if (opts.replaceFileInput) {
          e.parentElement?.append(h("span", {}, file.name));
          e.remove();
        }
      },
      selectOption: async () => {
        throw new Error("not used on Ashby");
      },
      nth: () => locator(selector),
      allTextContents: async () => all().map((e) => e.textContent),
      locator: (s) => locator(`${selector} ${s}`),
    };
  };

  /** What one question holds, as readFieldValues tells it (that one needs a real window). */
  const heldBy = (e: FakeEl | null): string[] => {
    if (!e) return [];
    const pressed = e.querySelectorAll('button[aria-pressed="true"]').map((b) => b.textContent.trim());
    if (pressed.length > 0) return pressed;
    const ticked = e.querySelectorAll("input").filter((i) => i.checked);
    if (ticked.length > 0) return ticked.map((i) => e.querySelectorAll("label").find((l) => l.attrs.for === i.attrs.id)?.textContent.trim() ?? "");
    const box = e.querySelector("textarea") ?? e.querySelectorAll("input").find((i) => !["radio", "checkbox"].includes(i.attrs.type ?? "text"));
    const value = box?.files[0]?.name ?? box?.value ?? "";
    return value.trim() === "" ? [] : [value];
  };

  const page: PageLike = {
    url: () => url,
    goto: async (u) => {
      url = u;
      visited.push(u);
    },
    content: async () => `<html><body>${body.textContent}</body></html>`,
    locator,
    waitForLoadState: async () => undefined,
    evaluate: async <A, R>(fn: (arg: A) => R, arg: A) => {
      if ((fn as unknown) === readFieldHelp) {
        const { selectors } = arg as { selectors: string[] };
        return selectors.map((s) => body.querySelector(s)?.querySelector(".ashby-application-form-question-description")?.textContent ?? "") as R;
      }
      if ((fn as unknown) === installDom) return undefined as R;
      if ((fn as unknown) === readFieldValues) return (arg as { selectors: string[] }).selectors.map((s) => heldBy(s ? body.querySelector(s) : null)) as R;
      const before = Object.getOwnPropertyDescriptor(globalThis, "document");
      Object.defineProperty(globalThis, "document", { value: document, configurable: true });
      try {
        return fn(arg);
      } finally {
        if (before) Object.defineProperty(globalThis, "document", before);
        else Reflect.deleteProperty(globalThis, "document");
      }
    },
  };

  /** The question's container, by the start of its label. */
  const question = (label: string): FakeEl => {
    const found = body.querySelectorAll('[class*="fieldEntry"]').find((e) => e.querySelector('[class*="question-title"]')?.textContent.startsWith(label));
    if (!found) throw new Error(`no question ${label}`);
    return found;
  };

  return { page, body, actions, heldBy, visited, question, submit: () => click(submit) };
}
