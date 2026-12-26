import { readFieldValues } from "../recheck";
import { fieldShowsValue, resolveOwnMenu } from "../greenhouse/actions";
import type { FileUpload, LocatorLike, PageLike } from "../types";
import { inspectWorkdaySession } from "../workday-auth";
import { inspectTarget, type Target } from "./actions";
import { scanPage, type GenericKind, type PageControl, type PageScan } from "./scan";

/**
 * Test double for any job site: pages by URL, each with fields, its own Apply / Next / Submit controls, iframes and
 * blockers. Every action is recorded with what it touched, so a test can prove what was never clicked. It does not model
 * the DOM: what the in-page scan sees on real markup is covered by browser.test.ts.
 */

export interface FakeField {
  id: string;
  kind: GenericKind;
  label: string;
  required?: boolean;
  options?: string[];
  value?: string;
  accept?: string;
  hint?: string;
  eeoSection?: boolean;
  multi?: boolean;
  maxLength?: number;
  /** This one value is silently dropped. */
  rejects?: string;
  /** The heading above it. */
  section?: string;
  /** Shown only once this field holds something. */
  revealedBy?: string;
}

export interface FakeSite {
  fields?: FakeField[];
  apply?: { text: string; href?: string; to?: string };
  next?: { text: string; to: string };
  /** Any other button or link; `to` is where clicking it goes. */
  buttons?: Array<Partial<PageControl> & { aid: string; text: string; to?: string }>;
  errors?: string[];
  cookieBanner?: boolean;
  reviewPage?: boolean;
  /** Next leaves the page as it is and shows these messages. */
  rejects?: string[];
  iframes?: string[];
  password?: boolean;
  captcha?: boolean;
  /** The page shows a signed-in Workday candidate. */
  signedIn?: boolean;
  content?: string;
  /** Values the site's resume parser writes after an upload, by field id. */
  prefill?: Record<string, string>;
}

export interface FakeAction {
  type: "goto" | "fill" | "click" | "press" | "type" | "select" | "check" | "upload";
  /** The field label or control text acted on. */
  target: string;
  detail?: string;
}

const gidSelector = /^\[data-applyos-aid="([\w-]+)"\]$/;
const optionSelector = /^\[data-applyos-opt="(\d+)"\]$/;

export function createFakeSite(sites: Record<string, FakeSite>, options: { redirects?: Record<string, string> } = {}) {
  let url = "about:blank";
  const actions: FakeAction[] = [];
  const values = new Map<string, string>();
  const files = new Map<string, FileUpload>();
  const typed = new Map<string, string>();
  let menu: { field: FakeField; texts: string[] } | null = null;

  const site = (): FakeSite => sites[url] ?? {};
  const visibleFields = () => (site().fields ?? []).filter((f) => !f.revealedBy || values.has(f.revealedBy));
  const valueOf = (f: FakeField) => values.get(f.id) ?? f.value ?? "";
  const isFilled = (f: FakeField) => (f.kind === "file" ? files.has(f.id) : valueOf(f) !== "");
  const find = (selector: string): { field: FakeField; option?: string } | null => {
    const gid = gidSelector.exec(selector)?.[1];
    if (!gid) return null;
    const [id = "", index] = gid.split("-");
    const field = visibleFields().find((f) => f.id === id);
    if (!field) return null;
    return index === undefined ? { field } : { field, option: field.options?.[Number(index)] };
  };

  let rejected: string[] = [];
  const controls = (): Array<PageControl & { to?: string; rejects?: boolean }> => {
    const s = site();
    const make = (c: Partial<PageControl> & { aid: string; text: string; to?: string }) => ({
      selector: `[data-applyos-aid="${c.aid}"]`,
      role: "button" as const,
      type: "button" as const,
      href: null,
      region: "main" as const,
      section: "",
      inForm: false,
      disabled: false,
      ...c,
    });
    return [
      ...(s.apply ? [make({ aid: "capply", text: s.apply.text, href: s.apply.href ?? null, ...(s.apply.href ? { role: "link" as const } : {}), ...(s.apply.to ? { to: s.apply.to } : {}) })] : []),
      ...(s.next ? [make({ aid: "cnext", text: s.next.text, to: s.next.to })] : []),
      ...(s.buttons ?? []).map(make),
      // A form on a real page has a way to send it; without one the agent does not call it ready.
      ...(!s.next && !s.password && visibleFields().length > 0 && !(s.buttons ?? []).some((b) => b.type === "submit") ? [make({ aid: "csubmit", text: "Submit application", type: "submit", inForm: true })] : []),
    ];
  };

  const scan = (): PageScan => {
    const s = site();
    return {
      fields: visibleFields().map((f) => {
        const grouped = f.kind === "radio" || f.kind === "yesno" || f.kind === "checkboxes";
        return {
          aid: f.id,
          selector: `[data-applyos-aid="${f.id}"]`,
          kind: f.kind,
          label: f.label,
          required: f.required ?? false,
          filled: isFilled(f),
          ...(f.options && f.kind !== "combobox" ? { options: f.options } : {}),
          ...(grouped ? { optionSelectors: (f.options ?? []).map((_, i) => `[data-applyos-aid="${f.id}-${i}"]`) } : {}),
          ...(f.accept ? { accept: f.accept } : {}),
          ...(f.hint ? { hint: f.hint } : {}),
          ...(f.eeoSection ? { eeoSection: true } : {}),
          ...(f.section ? { section: f.section } : {}),
          ...(f.multi ? { multi: true } : {}),
          ...(f.maxLength ? { maxLength: f.maxLength } : {}),
        };
      }),
      controls: controls().map((c) => {
        const copy = { ...c };
        delete copy.to;
        return copy;
      }),
      errors: rejected.length > 0 ? rejected : (s.errors ?? []),
      cookieBanner: s.cookieBanner ?? false,
      reviewPage: s.reviewPage ?? false,
      iframes: s.iframes ?? [],
      password: s.password ?? false,
      captcha: s.captcha ?? false,
    };
  };

  const inspect = (selector: string): Target => {
    const base: Target = { found: true, tag: "input", type: "text", text: "", inLink: false, buttonType: "", combo: false, option: false, toggle: false, editable: false, pressed: false, value: "" };
    const opt = optionSelector.exec(selector);
    if (opt) return { ...base, tag: "li", type: "", text: menu?.texts[Number(opt[1])] ?? "", option: true };
    const control = controls().find((c) => c.selector === selector);
    if (control) return { ...base, tag: control.role === "link" ? "a" : "button", type: control.type === "submit" ? "submit" : "button", text: control.text, inLink: control.role === "link" };
    const hit = find(selector);
    if (!hit) return { ...base, found: false };
    const { field, option } = hit;
    switch (field.kind) {
      case "yesno":
        return { ...base, tag: "button", type: "button", text: option ?? "", toggle: true, pressed: values.get(field.id) === option };
      case "radio":
        return { ...base, type: "radio" };
      case "checkbox":
      case "checkboxes":
        return { ...base, type: "checkbox" };
      case "select":
        return { ...base, tag: "select", type: "" };
      case "textarea":
        return { ...base, tag: "textarea", type: "" };
      case "file":
        return { ...base, type: "file" };
      case "combobox":
        return { ...base, combo: true };
      default:
        return { ...base, type: field.kind };
    }
  };

  const nameOf = (selector: string) => {
    const opt = optionSelector.exec(selector);
    if (opt) return menu?.texts[Number(opt[1])] ?? "";
    const hit = find(selector);
    return hit ? (hit.option !== undefined ? `${hit.field.label}: ${hit.option}` : hit.field.label) : selector;
  };

  const locator = (selector: string): LocatorLike => {
    const record = (type: FakeAction["type"], detail?: string) => actions.push({ type, target: nameOf(selector), ...(detail !== undefined ? { detail } : {}) });
    const set = (v: string) => {
      const hit = find(selector);
      if (hit && hit.field.rejects !== v) values.set(hit.field.id, v);
    };
    return {
      count: async () => (find(selector) ? 1 : 0),
      fill: async (v) => {
        record("fill", v);
        set(v);
      },
      click: async () => {
        const control = controls().find((c) => c.selector === selector);
        if (control) {
          actions.push({ type: "click", target: control.text });
          if (control.aid === "cnext" && site().rejects) rejected = site().rejects ?? [];
          else if (control.to) url = control.to;
          return;
        }
        record("click");
        const opt = optionSelector.exec(selector);
        if (opt && menu) {
          values.set(menu.field.id, menu.texts[Number(opt[1])] ?? "");
          typed.delete(menu.field.id);
          menu = null;
          return;
        }
        const hit = find(selector);
        if (hit?.field.kind === "yesno" && hit.option !== undefined) values.set(hit.field.id, hit.option);
      },
      press: async (key) => {
        record("press", key);
        const hit = find(selector);
        if (hit && key === "Backspace") typed.delete(hit.field.id);
      },
      pressSequentially: async (v) => {
        record("type", v);
        const hit = find(selector);
        if (hit) typed.set(hit.field.id, v);
      },
      inputValue: async () => {
        const hit = find(selector);
        return hit ? (hit.field.kind === "combobox" ? (typed.get(hit.field.id) ?? "") : valueOf(hit.field)) : "";
      },
      isChecked: async () => {
        const hit = find(selector);
        return hit ? (values.get(hit.field.id) ?? "").split("|").includes(hit.option ?? "on") : false;
      },
      selectOption: async (v) => {
        record("select", v);
        set(v);
      },
      check: async () => {
        record("check");
        const hit = find(selector);
        if (!hit) return;
        const before = hit.field.kind === "checkboxes" ? values.get(hit.field.id) : undefined;
        values.set(hit.field.id, before ? `${before}|${hit.option ?? "on"}` : (hit.option ?? "on"));
      },
      setInputFiles: async (file) => {
        record("upload", file.name);
        const hit = find(selector);
        if (hit) files.set(hit.field.id, file);
        for (const [id, v] of Object.entries(site().prefill ?? {})) values.set(id, v);
      },
      nth: () => locator(selector),
      allTextContents: async () => [],
      getAttribute: async () => null,
      locator: (s) => locator(s),
    };
  };

  const page: PageLike = {
    url: () => url,
    goto: async (u) => {
      actions.push({ type: "goto", target: u });
      url = options.redirects?.[u] ?? u;
    },
    content: async () => site().content ?? "<html></html>",
    waitForLoadState: async () => undefined,
    locator,
    evaluate: (async (fn: unknown, arg: unknown) => {
      if (fn === scanPage) return scan();
      if (fn === inspectWorkdaySession) return site().signedIn ?? false;
      if (fn === readFieldValues) {
        return (arg as { selectors: string[] }).selectors.map((selector) => {
          const field = find(selector)?.field;
          if (!field) return [];
          if (field.kind === "file") return [files.get(field.id)?.name ?? ""].filter(Boolean);
          const held = valueOf(field);
          return held === "" ? [] : field.kind === "checkboxes" ? held.split("|") : [held];
        });
      }
      if (fn === inspectTarget) return inspect((arg as { selector: string }).selector);
      if (fn === resolveOwnMenu) {
        const field = find((arg as { inputSelector: string }).inputSelector)?.field;
        const query = field ? (typed.get(field.id) ?? "").toLowerCase() : "";
        const texts = (field?.options ?? []).filter((o) => o.toLowerCase().includes(query));
        menu = field ? { field, texts } : null;
        return { texts, via: "controls", noOptions: texts.length === 0, diag: { expanded: "true", hasControls: true, hasActiveDesc: false, inputId: "x", ancestorClasses: [] } };
      }
      if (fn === fieldShowsValue) {
        const field = find((arg as { inputSelector: string }).inputSelector)?.field;
        return field ? values.has(field.id) : false;
      }
      return undefined;
    }) as PageLike["evaluate"],
  };

  return {
    page,
    actions,
    values,
    files,
    /** What was clicked, by field label / option text / control text. */
    clicks: () => actions.filter((a) => a.type === "click").map((a) => a.target),
    humanGoes: (to: string) => void (url = to),
    humanFills: (id: string, v = "x") => void values.set(id, v),
  };
}
