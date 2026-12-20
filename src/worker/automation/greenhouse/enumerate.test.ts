import { describe, expect, it } from "vitest";
import { enumerateFormFields, rawFieldsSchema, tagApplyControl, visibleChallenge } from "./enumerate";

/**
 * There is no DOM library in node_modules (no jsdom/happy-dom) and Playwright browsers are not installed here, so the
 * in-page functions are exercised against a tiny hand-written fake DOM. That proves they are self-contained (they are
 * rebuilt from source text with only the fake globals in scope) and that the output passes the Zod schema. It does NOT
 * prove behaviour on real Greenhouse markup.
 */

interface FakeEl {
  tagName: string;
  id: string;
  value: string;
  checked: boolean;
  required: boolean;
  textContent: string;
  files: { length: number };
  options: unknown[];
  parentElement: FakeEl | null;
  attrs: Record<string, string>;
  getAttribute(n: string): string | null;
  setAttribute(n: string, v: string): void;
  getClientRects(): unknown[];
  closest(sel: string): FakeEl | null;
  contains(other: unknown): boolean;
  querySelector(sel: string): FakeEl | null;
  href?: string;
}

function el(tag: string, attrs: Record<string, string> = {}, extra: Partial<FakeEl> = {}): FakeEl {
  const e: FakeEl = {
    tagName: tag.toUpperCase(), id: attrs.id ?? "", value: "", checked: false, required: false, textContent: "", files: { length: 0 }, options: [],
    parentElement: null, attrs: { ...attrs },
    getAttribute(n) { return n in this.attrs ? this.attrs[n] : null; },
    setAttribute(n, v) { this.attrs[n] = v; },
    getClientRects() { return [{}]; },
    closest() { return null; },
    contains() { return false; },
    querySelector() { return null; },
    ...extra,
  };
  return e;
}

function run<T>(fn: (...a: never[]) => T, doc: unknown, args: unknown[]): T {
  const rebuilt = new Function("document", "window", "CSS", `return (${fn.toString()})`)(
    doc, { getComputedStyle: () => ({ opacity: "1", visibility: "visible", display: "block" }), location: { origin: "https://job-boards.greenhouse.io" } },
    { escape: (s: string) => s },
  ) as (...a: unknown[]) => T;
  return rebuilt(...args);
}

describe("enumerateFormFields (fake DOM)", () => {
  it("is self-contained and returns schema-valid descriptors", () => {
    const input = el("input", { id: "first_name", type: "text", "aria-required": "true" }, { value: "" });
    const label = el("label", {}, { textContent: "First Name *" });
    const form = el("form", { id: "application-form" }, { querySelectorAll: () => [input] } as Partial<FakeEl>);
    const doc = {
      querySelector: (sel: string) => (sel.includes("application-form") ? form : sel.startsWith('label[for="first_name"') ? label : null),
      querySelectorAll: () => [input],
      getElementById: () => null,
    };
    const out = run(enumerateFormFields, doc, [{ tag: false }]);
    const parsed = rawFieldsSchema.parse(out);
    expect(parsed).toEqual([{ selector: "#first_name", label: "First Name *", kind: "text", required: true, filled: false, eeoSection: false }]);
  });

  it("returns [] when there is no application form", () => {
    expect(run(enumerateFormFields, { querySelector: () => null }, [{ tag: true }])).toEqual([]);
  });

  it("only tags elements when asked to; polling (tag=false) leaves the DOM alone", () => {
    const input = el("input", { type: "text" }, { value: "x" });
    const form = el("form", {}, { querySelectorAll: () => [input] } as Partial<FakeEl>);
    const doc = { querySelector: (sel: string) => (sel.includes("application-form") ? form : null), querySelectorAll: () => [input, input], getElementById: () => null };
    expect(run(enumerateFormFields, doc, [{ tag: false }])).toEqual([]);
    expect(input.attrs["data-applyos-field"]).toBeUndefined();
    const tagged = run(enumerateFormFields, doc, [{ tag: true }]);
    expect(rawFieldsSchema.parse(tagged)[0]).toMatchObject({ selector: '[data-applyos-field="f1"]', filled: true });
    expect(input.attrs["data-applyos-field"]).toBe("f1");
  });
});

describe("tagApplyControl / visibleChallenge (fake DOM)", () => {
  it("tags only an exact 'Apply' control outside the form and never a submit button", () => {
    const submit = el("button", { type: "submit" }, { textContent: "Submit application" });
    const wrong = el("a", { href: "https://evil.example/apply" }, { textContent: "Apply", href: "https://evil.example/apply" });
    const right = el("a", { href: "#app" }, { textContent: "Apply", href: "https://job-boards.greenhouse.io/x#app" });
    const doc = { querySelectorAll: () => [submit, wrong, right] };
    expect(run(tagApplyControl, doc, [])).toBe(true);
    expect(right.attrs["data-applyos-apply"]).toBe("1");
    expect(submit.attrs["data-applyos-apply"]).toBeUndefined();
    expect(wrong.attrs["data-applyos-apply"]).toBeUndefined();
    expect(run(tagApplyControl, { querySelectorAll: () => [submit] }, [])).toBe(false);
  });

  it("ignores the invisible reCAPTCHA anchor frame but sees a visible challenge frame", () => {
    const anchor = el("iframe", { src: "https://www.google.com/recaptcha/enterprise/anchor?size=invisible" });
    const challenge = el("iframe", { src: "https://www.google.com/recaptcha/enterprise/bframe?x=1" });
    expect(run(visibleChallenge, { querySelectorAll: () => [anchor] }, [])).toBe(false);
    expect(run(visibleChallenge, { querySelectorAll: () => [anchor, challenge] }, [])).toBe(true);
  });
});
