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

  it.each([["MM/DD/YYYY", false], ["Select...", false], ["https://", false], ["Jane", true]] as const)("a box showing %s is filled: %s", (value, filled) => {
    const input = el("input", { id: "q", type: "text" }, { value });
    const label = el("label", {}, { textContent: "Start" });
    const form = el("form", { id: "application-form" }, { querySelectorAll: () => [input] } as Partial<FakeEl>);
    const doc = {
      querySelector: (sel: string) => (sel.includes("application-form") ? form : sel.startsWith('label[for="q"') ? label : null),
      querySelectorAll: () => [input],
      getElementById: () => null,
    };
    const out = rawFieldsSchema.parse(run(enumerateFormFields, doc, [{ tag: false }]));
    expect(out[0]?.filled).toBe(filled);
    expect(out[0]).not.toHaveProperty("held");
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

describe("enumerateFormFields: Greenhouse file-upload group (fake DOM mirroring Affirm)", () => {
  /**
   * <div role=group aria-labelledby="upload-label-resume" aria-required=true class="file-upload">
   *   <div id="upload-label-resume" class="label upload-label">Resume/CV<span class="required">*</span></div>
   *   <button>Attach</button><label class="visually-hidden" for="resume">Attach</label><input id="resume" type=file>
   */
  function fileDoc(headingText: string, id: string, opts: { required: boolean; uploaded?: string }) {
    const input = el("input", { id, type: "file", accept: ".pdf,.doc,.docx,.txt,.rtf" });
    const heading = el("div", { id: `upload-label-${id}`, class: "label upload-label" }, { textContent: headingText });
    const attach = el("label", { for: id, class: "visually-hidden" }, { textContent: "Attach" });
    const name = el("p", { class: "body body__secondary" }, { textContent: opts.uploaded ?? "" });
    const groupAttrs: Record<string, string> = { class: "file-upload", role: "group", "aria-labelledby": `upload-label-${id}` };
    if (opts.required) groupAttrs["aria-required"] = "true";
    const group = el("div", groupAttrs, {
      textContent: headingText,
      querySelectorAll: () => [heading, attach],
      querySelector: (sel: string) => (sel.includes("body__secondary") && opts.uploaded ? name : sel.includes("input[type") && !opts.uploaded ? input : null),
    } as Partial<FakeEl>);
    input.closest = (sel: string) => (sel === ".file-upload" ? group : null);
    const form = el("form", { id: "application-form" }, {
      querySelectorAll: (sel: string) => (sel.includes("file-upload") ? [group] : opts.uploaded ? [] : [input]),
    } as Partial<FakeEl>);
    const doc = {
      querySelector: (sel: string) => (sel.includes("application-form") ? form : sel === `label[for="${id}"]` ? attach : null),
      querySelectorAll: () => [input],
      getElementById: (i: string) => (i === heading.id ? heading : null),
    };
    return { doc, input };
  }

  it("labels the input from the group's aria-labelledby heading; required from the group's aria-required", () => {
    const { doc } = fileDoc("Resume/CV*", "resume", { required: true });
    const [f] = rawFieldsSchema.parse(run(enumerateFormFields, doc, [{ tag: false }]));
    expect(f).toMatchObject({
      selector: "#resume", label: "Resume/CV*", kind: "file", required: true, filled: false, group: '.file-upload[aria-labelledby="upload-label-resume"]',
    });
  });

  it("an optional cover letter group is not required", () => {
    const { doc } = fileDoc("Cover Letter", "cover_letter", { required: false });
    const [f] = rawFieldsSchema.parse(run(enumerateFormFields, doc, [{ tag: false }]));
    expect(f).toMatchObject({ selector: "#cover_letter", label: "Cover Letter", kind: "file", required: false });
  });

  it("after an upload the input is gone: the group shows the file name and is listed as a FILLED required file field", () => {
    const { doc } = fileDoc("Resume/CV*", "resume", { required: true, uploaded: "test-resume.pdf" });
    const out = rawFieldsSchema.parse(run(enumerateFormFields, doc, [{ tag: false }]));
    expect(out).toEqual([
      { selector: '.file-upload[aria-labelledby="upload-label-resume"]', label: "Resume/CV*", kind: "file", required: true, filled: true, eeoSection: false },
    ]);
  });

  it("an input that still holds a file counts as filled", () => {
    const { doc, input } = fileDoc("Resume/CV*", "resume", { required: true });
    input.files = { length: 1 };
    const [f] = rawFieldsSchema.parse(run(enumerateFormFields, doc, [{ tag: false }]));
    expect(f?.filled).toBe(true);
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

describe("enumerateFormFields checkbox groups (fake DOM)", () => {
  it("reads boxes sharing a name under one fieldset legend as a single question", () => {
    const legend = el("legend", {}, { textContent: "Language Skills*" });
    const fieldset = el("fieldset", {}, { querySelector: (s: string) => (s === "legend" ? legend : null) });
    const box = (id: string) => el("input", { id, type: "checkbox", name: "q[]" }, { closest: (s: string) => (s === "fieldset" ? fieldset : null) });
    const inputs = [box("a"), box("b")];
    const texts: Record<string, string> = { a: "English", b: "Spanish" };
    const form = el("form", {}, { querySelectorAll: () => inputs } as Partial<FakeEl>);
    const doc = {
      querySelector: (s: string) => {
        if (s.includes("application-form")) return form;
        const id = /^label\[for="(\w+)"\]$/.exec(s)?.[1];
        return id ? el("label", {}, { textContent: texts[id] ?? "" }) : null;
      },
      querySelectorAll: (s: string) => (s === "#a" || s === "#b" ? [1] : []),
      getElementById: () => null,
    };

    const fields = rawFieldsSchema.parse(run(enumerateFormFields, doc, [{ tag: true }]));
    expect(fields).toEqual([
      expect.objectContaining({ kind: "checkboxes", label: "Language Skills*", required: true, filled: false, options: ["English", "Spanish"], optionSelectors: ["#a", "#b"] }),
    ]);
  });
});
