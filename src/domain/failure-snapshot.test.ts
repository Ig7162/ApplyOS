import { afterEach, describe, expect, it, vi } from "vitest";
import { createFailureCapture, type FailureRecord } from "@/worker/automation/failure-snapshot";
import type { PageLike } from "@/worker/automation/types";
import { MAX_SNAPSHOT_BYTES, scrubSnapshot, snapshotToHtml, type SnapshotNode } from "./failure-snapshot";

/** Just enough DOM for the in-page capture. */
class FakeElement {
  parentElement: FakeElement | null = null;
  readonly childNodes: Array<FakeElement | { nodeType: 3; textContent: string }>;
  readonly attributes: Array<{ name: string; value: string }>;
  /** What a browser holds apart from attributes: the capture must never read these. */
  value = "typed-secret";
  checked = true;
  constructor(readonly tagName: string, attrs: Record<string, string> = {}, ...kids: Array<FakeElement | string>) {
    this.attributes = Object.entries(attrs).map(([name, value]) => ({ name, value }));
    this.childNodes = kids.map((k) => (typeof k === "string" ? { nodeType: 3 as const, textContent: k } : k));
    for (const c of this.children) c.parentElement = this;
  }
  get children(): FakeElement[] {
    return this.childNodes.filter((n): n is FakeElement => n instanceof FakeElement);
  }
  getAttribute = (name: string) => this.attributes.find((a) => a.name === name)?.value ?? null;
  hasAttribute = (name: string) => this.getAttribute(name) !== null;
  querySelectorAll(): FakeElement[] {
    const control = (c: FakeElement) => ["INPUT", "SELECT", "TEXTAREA"].includes(c.tagName) && c.getAttribute("type") !== "hidden";
    return this.children.flatMap((c) => [...(control(c) ? [c] : []), ...c.querySelectorAll()]);
  }
}
const el = (tag: string, attrs: Record<string, string> = {}, ...kids: Array<FakeElement | string>) => new FakeElement(tag.toUpperCase(), attrs, ...kids);

const known = { identity: ["Zelda Quimby", "Zelda", "Quimby", "zelda.q@example.test", "910-555-0188", "Initech"], place: ["Wilmington"] };

const dom = () => {
  const input = el("input", { type: "text", name: "q1", value: "my-input-value", "aria-valuetext": "spoken-value", "data-value": "data-secret", onclick: "steal()" });
  const root = el(
    "div",
    { class: "field zelda-quimby", "data-automation-id": "formField-team" },
    el("label", { for: "q1" }, "Which team, Zelda? Mail zelda.q@example.test or other@corp.io, call (910) 555-0188"),
    input,
    el("input", { type: "hidden", name: "csrf", value: "hidden-secret" }),
    el("input", { type: "checkbox", name: "q1", checked: "", value: "checkbox-value" }),
    el("textarea", {}, "my essay text"),
    el("div", { contenteditable: "true" }, el("p", {}, "rich editor text")),
    el("div", { class: "select__single-value" }, "chosen-option"),
    el("div", {}, "loose text a widget shows"),
    el("button", { "aria-haspopup": "listbox" }, "picked-in-dropdown"),
    el("select", {}, el("option", { value: "opt-secret", selected: "" }, "Platform"), el("option", {}, "University of North Carolina Wilmington")),
    el("a", { href: "https://example.com/u/zelda?token=abc" }, "profile"),
    el("span", { class: "question-help" }, "See https://docs.example.com/a/b?x=1 near Wilmington"),
  );
  return { root };
};

const SECRETS = [
  "typed-secret", "my-input-value", "spoken-value", "data-secret", "steal", "hidden-secret", "csrf", "checkbox-value", "checked", "my essay text",
  "rich editor text", "chosen-option", "loose text", "picked-in-dropdown", "opt-secret", "selected", "Zelda", "zelda", "Quimby", "other@corp.io",
  "555-0188", "token=abc", "/a/b",
];

afterEach(() => vi.unstubAllGlobals());

describe("failure snapshots", () => {
  it("keeps structure and page text, and no value", async () => {
    const { root } = dom();
    vi.stubGlobal("document", { querySelector: () => root });
    const saved: FailureRecord[] = [];
    const page = {
      url: () => "https://jobs.example.com/apply?candidate=zelda",
      evaluate: async <A, R>(fn: (arg: A) => R, arg: A) => fn(arg),
    } as unknown as PageLike;
    const capture = createFailureCapture({ page, ats: "generic", known, save: async (r) => void saved.push(r), log: () => undefined });
    await capture({ selector: "#q1", label: "Which team, Zelda? *", kind: "select", outcome: "DEGRADED:NO_OPTION" });
    await capture({ selector: "#q1", label: "What is your gender?", kind: "select", outcome: "NEEDS_HUMAN_MAPPER" });
    await capture({ selector: "#q1", label: "Another", kind: "select", outcome: "FILLED" });

    expect(saved).toHaveLength(1);
    const text = JSON.stringify(saved);
    for (const secret of SECRETS) expect(text, secret).not.toContain(secret);
    expect(saved[0]).toMatchObject({ host: "jobs.example.com", outcome: "DEGRADED:NO_OPTION" });
    // Option texts stay, school names included.
    expect(text).toContain("Platform");
    expect(text).toContain("University of North Carolina Wilmington");
    expect(text).toContain("formField-team");
    expect(text).toContain("docs.example.com near [value]");
  });

  it("scrubs even a tree that still holds values", () => {
    const raw: SnapshotNode = {
      tag: "div",
      attrs: { value: "leak-1", "data-selected": "leak-2", "aria-checked": "true", "aria-label": "Mail zelda.q@example.test", href: "https://x.test/leak-3" },
      children: [
        { tag: "textarea", text: "leak-4", children: [{ tag: "span", text: "leak-5" }] },
        { tag: "input", attrs: { type: "hidden", id: "leak-6" } },
        { tag: "input", attrs: { type: "text" }, text: "leak-7" },
      ],
    };
    const text = JSON.stringify(scrubSnapshot(raw, known));
    expect(text).not.toMatch(/leak|zelda|true/);
  });

  it("caps a big field and renders a fixture", () => {
    const big: SnapshotNode = { tag: "select", children: Array.from({ length: 300 }, (_, i) => ({ tag: "option", text: `Option <${i}> ${"x".repeat(60)}` })) };
    const small = scrubSnapshot(big, known)!;
    expect(new TextEncoder().encode(JSON.stringify(small)).length).toBeLessThanOrEqual(MAX_SNAPSHOT_BYTES);
    expect(snapshotToHtml(small)).toContain("<option>Option &lt;0&gt;");
  });
});

describe("the field's wrapper", () => {
  it("climbs from a control to its own label and no further than the next field", async () => {
    const input = el("input", { name: "a" });
    el("form", {}, el("div", {}, el("div", {}, el("label", {}, "Mine"), input), el("div", {}, el("label", {}, "Theirs"), el("input", { name: "b" }))));
    vi.stubGlobal("document", { querySelector: () => input });
    const { captureFieldStructure } = await import("@/worker/automation/failure-snapshot");
    const text = JSON.stringify(captureFieldStructure({ selector: "#a" }));
    expect(text).toContain("Mine");
    expect(text).not.toContain("Theirs");
  });
});
