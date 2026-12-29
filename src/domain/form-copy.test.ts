import { describe, expect, it } from "vitest";
import { createZip, readZip } from "@/lib/zip";
import { atsOfHost, copyProblems, hostFamily, MAX_FORM_COPY_BYTES, sanitizeFormCopy, type FormNode } from "./form-copy";
import { planImport, type FormManifest } from "./form-copy-import";

const KNOWN = { identity: ["Zelda Quimby", "Zelda", "Quimby", "zelda@example.test", "+1 910-555-0188", "Harbor Labs"], place: ["Wilmington"] };
const el = (t: string, a: Record<string, string> = {}, c: (FormNode | string)[] = []): FormNode => ({ t, a, c });
const page = (...c: (FormNode | string)[]) => ({ title: "Apply, Zelda", body: el("body", {}, c) });

describe("sanitizeFormCopy", () => {
  const html = sanitizeFormCopy(
    page(
      el("script", {}, ["window.token = 'abc'"]),
      el("style", {}, ["a{}"]),
      el("img", { src: "https://track.example/p.gif?u=1" }),
      el("form", { action: "https://x.example/post?csrf=SECRET1", onsubmit: "send()", id: "application_form_12345678" }, [
        el("label", { for: "question_98765432", onclick: "x()" }, ["Why this team, Zelda? Write to jobs@corp.example or (212) 555-0100"]),
        el("input", { id: "question_98765432", value: "Zelda Quimby", type: "text", required: "", "data-qa": "first", "data-blob": "SECRET2", "data-testid": "https://x.example/?t=SECRET3" }),
        el("input", { type: "hidden", name: "authenticity_token", value: "SECRET4" }),
        el("input", { type: "checkbox", checked: "", "aria-checked": "true" }),
        el("input", { type: "submit", value: "Submit application" }),
        el("textarea", {}, ["SECRET5 typed words"]),
        el("div", { contenteditable: "true" }, ["SECRET6"]),
        el("select", {}, [el("option", { value: "" }, ["Select..."]), el("option", { value: "SECRET7", selected: "" }, ["Wilmington Campus"])]),
        el("div", { class: "select__single-value" }, ["SECRET8"]),
        el("a", { href: "https://x.example/p?session=SECRET9" }, ["Privacy"]),
        el("p", {}, ["I live in Wilmington and worked at Harbor Labs"]),
      ]),
      el("div", { class: "job-description" }, [el("p", {}, ["long prose ".repeat(500)])]),
      el("iframe", { src: "https://other.example/x?k=SECRET10" }),
    ),
    KNOWN,
  )!;

  it("keeps structure and wording", () => {
    expect(html).toContain('id="application_form_12345678"');
    expect(html).toContain('for="question_98765432"');
    expect(html).toContain('id="question_98765432"');
    expect(html).toContain('required=""');
    expect(html).toContain('data-qa="first"');
    expect(html).toContain('value="Submit application"');
    expect(html).toContain('<option value="">Select...</option>');
    expect(html).toContain('href="#"');
    expect(html).toContain('aria-checked="false"');
    // An option is the page's own wording, so a place name stays there.
    expect(html).toContain("<option>Wilmington Campus</option>");
  });

  it("drops values, scripts, handlers, addresses, tokens and personal data", () => {
    for (const gone of ["SECRET", "window.token", "<script", "<style", "<img", "onclick", "onsubmit", "action=", "src=", "Zelda", "Quimby", "jobs@corp", "555-0100", " checked=", " selected=", "Harbor Labs", "I live in Wilmington"]) {
      expect(html).not.toContain(gone);
    }
    expect(copyProblems(html)).toEqual([]);
  });

  it("trims long prose", () => {
    expect(html.match(/long prose/g)!.length).toBeLessThan(80);
  });

  it("writes shadow roots declaratively and keeps a covered checkbox covered", () => {
    const out = sanitizeFormCopy(
      page(
        { t: "my-field", a: {}, c: [], shadow: [el("input", { type: "text" })] },
        { t: "input", a: { type: "checkbox" }, s: { d: "block", o: 0, p: "absolute", x: 4, y: 8, w: 18, h: 18 } },
      ),
      KNOWN,
    )!;
    expect(out).toContain('<my-field><template shadowrootmode="open"><input type="text"></template></my-field>');
    expect(out).toMatch(/opacity:0;position:absolute;left:4px;top:8px;width:18px;height:18px/);
  });

  it("keeps nothing it cannot keep whole", () => {
    const huge = page(...Array.from({ length: 2900 }, (_, i) => el("input", { id: `field_${i}_${"x".repeat(200)}` })));
    expect(sanitizeFormCopy(huge, KNOWN)).toBeNull();
    expect(sanitizeFormCopy({ nope: 1 }, KNOWN)).toBeNull();
    expect(MAX_FORM_COPY_BYTES).toBe(400 * 1024);
  });

  it("groups sites into families", () => {
    expect([atsOfHost("boards.greenhouse.io"), atsOfHost("jobs.lever.co"), atsOfHost("careers.acme.com")]).toEqual(["greenhouse", "lever", "other"]);
    expect([hostFamily("acme.wd5.myworkdayjobs.com"), hostFamily("careers.acme.com")]).toEqual(["workday", "acme.com"]);
  });
});

describe("importing a download", () => {
  const good = '<!doctype html>\n<html><head><meta charset="utf-8"><title>Apply</title></head><body><label for="a">Name</label><input id="a"></body></html>\n';
  const zipOf = (pages: string[], labels: string[] = []) => {
    const manifest: FormManifest = {
      version: 1,
      copies: pages.map((_, i) => ({ file: `copies/${i + 1}.html`, ats: "other", host: "../../Careers.Acme.com", capturedAt: "2026-12-26T00:00:00Z", signature: `${i}`.repeat(16).slice(0, 16), fields: [{ label: labels[i] ?? "Name", kind: "combobox", required: true }] })),
    };
    return readZip(createZip([{ path: "manifest.json", content: JSON.stringify(manifest) }, ...pages.map((content, i) => ({ path: `copies/${i + 1}.html`, content }))]));
  };

  it("drafts an expected file under a name of its own making", () => {
    const plan = planImport(zipOf([good]));
    expect(plan.refused).toEqual([]);
    expect(plan.forms[0]).toMatchObject({ name: "careers-acme-com-00000000", expected: { reviewed: false, source: "captured", fields: [{ readOnly: true }], wrong: [] } });
  });

  it("drafts a form that failed with its lists playing, and refuses a contact detail inside one", () => {
    const failed = (option: string) => {
      const files = zipOf([good], ["Team"]);
      const manifest = JSON.parse(files[0]!.content) as FormManifest;
      manifest.copies[0]!.failures = [
        { label: "Team", kind: "combobox", required: true, outcome: "DEGRADED:NO_OPTION", list: { widget: "combobox", searches: [{ typed: "", enter: false, answer: "listed", count: 1, options: [option] }] } },
        { label: "Office", kind: "combobox", required: true, outcome: "DEGRADED:FAILED", covered: { cause: "COVERED_MENU", by: "Team" } },
      ];
      return planImport([{ path: "manifest.json", content: JSON.stringify(manifest) }, ...files.slice(1)]);
    };
    const [form] = failed("Platform").forms;
    expect(form).toMatchObject({ name: "careers-acme-com-00000000-failed", expected: { reviewed: false, failures: [{ label: "Team", want: "filled" }, { label: "Office", want: "reached" }] } });
    expect(form!.expected.fields[0]).not.toHaveProperty("readOnly");
    expect(failed("Call 910-555-0188").refused).toHaveLength(1);
  });

  it.each([
    ["a script", "<script>x()</script>"],
    ["an event handler", '<div onclick="x()">a</div>'],
    ["an email address", "<p>write to jo@corp.example</p>"],
    ["a phone number", "<p>call 910-555-0188</p>"],
    ["a filled value", '<input value="Jo">'],
    ["a chosen option", '<input type="checkbox" checked>'],
    ["text in a text box", "<textarea>hello</textarea>"],
    ["an address", '<img src="https://x.example/a">'],
    ["a link address", '<a href="https://x.example/a?t=1">a</a>'],
  ])("refuses %s", (why, bad) => {
    const plan = planImport(zipOf([good.replace("<body>", `<body>${bad}`)]));
    expect(plan.forms).toEqual([]);
    expect(plan.refused[0]!.why).toContain(why);
  });

  it("refuses a phone or email in the field wording, and a zip that is not ours", () => {
    expect(planImport(zipOf([good], ["Call 910-555-0188"])).refused).toHaveLength(1);
    expect(() => readZip(Buffer.from("hello, this is not a zip file at all"))).toThrow();
  });
});
