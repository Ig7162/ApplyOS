/**
 * A saved copy of a real BLANK job form, for replaying in tests (real-forms.browser.test.ts). Pure. The page reader
 * (worker/xray/form-copy-page.ts) only reduces what reaches this file: what may be kept is decided HERE. Structure and
 * the page's own wording, never a value, a script, a URL, or anything holding what we know about the candidate.
 */
import { z } from "zod";
import { scrubber, type KnownValues } from "./failure-snapshot";
import type { XrayQuestion } from "./xray";

export const MAX_FORM_COPY_BYTES = 400 * 1024;
export const FORM_COPY_RETENTION_DAYS = 90;
/** Kept per user and ATS; "other" covers many unrelated sites, so it keeps more. */
export const FORM_COPIES_PER_ATS = 8;
export const FORM_COPIES_OTHER = 24;

export const FORM_COPY_ATS = ["greenhouse", "ashby", "lever", "workday", "other"] as const;
export type FormCopyAts = (typeof FORM_COPY_ATS)[number];

export const formCopyFieldSchema = z.object({ label: z.string().max(2000), kind: z.string().max(40), required: z.boolean() });
export type FormCopyField = z.infer<typeof formCopyFieldSchema>;
export const formCopyFields = (questions: readonly Pick<XrayQuestion, "label" | "kind" | "required">[]): FormCopyField[] =>
  questions.map(({ label, kind, required }) => ({ label, kind, required }));

export function atsOfHost(host: string): FormCopyAts {
  const h = host.toLowerCase();
  if (/(^|\.)greenhouse\.io$/.test(h)) return "greenhouse";
  if (h === "jobs.ashbyhq.com") return "ashby";
  if (h === "jobs.lever.co" || h === "jobs.eu.lever.co") return "lever";
  if (/(^|\.)myworkdayjobs\.com$/.test(h)) return "workday";
  return "other";
}

/** One family = one ATS, else the site's last two labels. */
export function hostFamily(host: string): string {
  const ats = atsOfHost(host);
  return ats === "other" ? host.toLowerCase().split(".").slice(-2).join(".") : ats;
}

// ---------- the tree the page reader returns ----------

const factsSchema = z.object({
  /** Computed display, only when it is not the tag's usual one. */
  d: z.string().max(30).optional(),
  v: z.enum(["hidden", "visible", "collapse"]).optional(),
  o: z.number().min(0).max(1).optional(),
  /** Set = the element is placed at x, y (relative to the nearest placed ancestor; fixed = to the viewport). */
  p: z.enum(["absolute", "fixed"]).optional(),
  x: z.number().int().min(-100_000).max(100_000).optional(),
  y: z.number().int().min(-100_000).max(100_000).optional(),
  w: z.number().int().min(0).max(100_000).optional(),
  h: z.number().int().min(0).max(100_000).optional(),
  z: z.number().int().min(-1_000_000_000).max(2_147_483_647).optional(),
  pe: z.boolean().optional(),
  /** A required star drawn by CSS after the element. */
  star: z.boolean().optional(),
  frame: z.enum(["same-origin", "cross-origin"]).optional(),
});
export type FormFacts = z.infer<typeof factsSchema>;

export interface FormNode {
  t: string;
  a?: Record<string, string> | undefined;
  s?: FormFacts | undefined;
  c?: (FormNode | string)[] | undefined;
  shadow?: (FormNode | string)[] | undefined;
}

const childSchema: z.ZodType<FormNode | string> = z.lazy(() => z.union([z.string().max(10_000), formNodeSchema]));
export const formNodeSchema: z.ZodType<FormNode> = z.lazy(() =>
  z.object({
    t: z.string().max(60),
    a: z.record(z.string(), z.string().max(5000)).optional(),
    s: factsSchema.optional(),
    c: z.array(childSchema).max(3000).optional(),
    shadow: z.array(childSchema).max(3000).optional(),
  }),
);
export const rawFormSchema = z.object({ title: z.string().max(1000), body: formNodeSchema });

// ---------- sanitizing ----------

const DROP_TAGS: ReadonlySet<string> = new Set([
  "script", "style", "link", "meta", "base", "noscript", "template", "svg", "img", "picture", "video", "audio", "source", "track",
  "canvas", "object", "embed", "applet", "math", "title", "head", "html",
]);
const VOID: ReadonlySet<string> = new Set(["area", "br", "col", "hr", "input", "wbr"]);
const PLAIN_ATTRS: ReadonlySet<string> = new Set([
  "type", "role", "required", "disabled", "readonly", "multiple", "maxlength", "accept", "tabindex", "hidden", "slot",
  "contenteditable", "inputmode", "min", "max", "step", "autocomplete", "lang", "open",
]);
/** Ids and hooks: matched by selectors, so digits stay (two ids must not become the same). */
const ID_ATTRS: ReadonlySet<string> = new Set([
  "id", "name", "for", "class", "aria-labelledby", "aria-describedby", "aria-controls", "aria-owns", "aria-errormessage",
]);
const DATA_ATTR = /^(data-(automation|testid|test|qa|ns-qa|field|option|demographic|question|ui|input|source)[a-z0-9-]*|ns-qa)$/;
const TEXT_ATTRS: ReadonlySet<string> = new Set(["placeholder", "title", "label", "alt", "aria-label", "aria-roledescription", "aria-placeholder"]);
/** States that say what was chosen: their presence matters to the scan, their value is always "no". */
const ARIA_CHOSEN: ReadonlySet<string> = new Set(["aria-checked", "aria-selected", "aria-pressed"]);
const ARIA_DROP: ReadonlySet<string> = new Set(["aria-valuenow", "aria-valuetext", "aria-activedescendant"]);
const ARIA_STATE: ReadonlySet<string> = new Set([
  "aria-hidden", "aria-required", "aria-invalid", "aria-disabled", "aria-haspopup", "aria-expanded", "aria-autocomplete", "aria-multiselectable",
  "aria-modal", "aria-level", "aria-valuemin", "aria-valuemax", "aria-readonly", "aria-live", "aria-atomic",
]);
/** Where a chosen or typed value is shown back. */
const SHOWN_VALUE = /single-?value|multi-?value|file-?name|selected-?(value|item)|upload(ed)?-?success/i;
const CONTROL_TAGS: ReadonlySet<string> = new Set(["input", "select", "textarea", "button", "form", "label", "legend", "iframe"]);
const CONTROL_ROLES = /^(radio|checkbox|combobox|listbox|switch|button|option|radiogroup|textbox|tab)$/;
/** Text under these is a question or a choice, not the page's prose. */
const QUESTION_TAGS: ReadonlySet<string> = new Set(["label", "legend", "option", "button", "h1", "h2", "h3", "h4", "h5", "h6", "a"]);
const QUESTION_MARK = /label|legend|question|consent|acknowledg/i;

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const TAG_RE = /^[a-z][a-z0-9-]{0,59}$/;

interface Limits {
  /** Characters of one text node outside a question. */
  text: number;
  /** Characters of a whole block that holds no control (a job description). */
  prose: number;
  options: number;
}

const holdsControl = (node: FormNode): boolean =>
  CONTROL_TAGS.has(node.t) || CONTROL_ROLES.test(node.a?.role ?? "") || "contenteditable" in (node.a ?? {}) || node.shadow !== undefined ||
  QUESTION_MARK.test(`${node.a?.class ?? ""} ${node.a?.["data-automation-id"] ?? ""}`) ||
  (node.c ?? []).some((c) => typeof c !== "string" && holdsControl(c));

function styleOf(tag: string, s: FormFacts | undefined): string {
  if (!s) return "";
  const out: string[] = [];
  if (s.d && /^[a-z-]+$/.test(s.d)) out.push(`display:${s.d}`);
  if (s.v) out.push(`visibility:${s.v}`);
  if (s.o !== undefined && s.o < 1) out.push(`opacity:${Math.round(s.o * 100) / 100}`);
  if (s.p) {
    out.push(`position:${s.p}`, `left:${s.x ?? 0}px`, `top:${s.y ?? 0}px`, `width:${s.w ?? 0}px`, `height:${s.h ?? 0}px`);
    // The box is the measured one, so nothing of the browser's own may add to it.
    out.push("margin:0", "padding:0", "border:0", "box-sizing:border-box", "min-width:0", "min-height:0", "overflow:visible");
  }
  if (s.z !== undefined) out.push(`z-index:${s.z}`);
  if (s.pe === false) out.push("pointer-events:none");
  if (s.pe === true) out.push("pointer-events:auto");
  return tag && out.length > 0 ? out.join(";") : "";
}

function serialize(raw: z.infer<typeof rawFormSchema>, known: KnownValues, limits: Limits): string {
  const scrub = scrubber(known);
  /** Keeps one leading and trailing space, so words in neighbouring elements stay apart. */
  const words = (value: string, max: number, option: boolean): string => {
    const clean = scrub(value, max, option);
    if (!clean) return /\s/.test(value) ? " " : "";
    return `${/^\s/.test(value) ? " " : ""}${clean}${/\s$/.test(value) ? " " : ""}`;
  };
  // Identifiers: only what names the candidate goes, never digits.
  const identity = scrubber({ identity: known.identity, place: [] });
  const identifier = (value: string): string => {
    if (/:\/\/|[?&][\w-]+=|@|%40/.test(value)) return "";
    const digitless = value.replace(/\d/g, "x");
    return identity(digitless, 400) === digitless.replace(/\s+/g, " ").trim().slice(0, 400) ? value.slice(0, 400) : "[value]";
  };

  const attributes = (node: FormNode): string => {
    const out: string[] = [];
    const type = (node.a?.type ?? "").toLowerCase();
    for (const [rawName, value] of Object.entries(node.a ?? {})) {
      const name = rawName.toLowerCase();
      if (!/^[a-z][a-z0-9-]*$/.test(name)) continue;
      let kept: string | null = null;
      if (PLAIN_ATTRS.has(name) || ARIA_STATE.has(name)) kept = identifier(value);
      else if (ID_ATTRS.has(name)) kept = identifier(value);
      else if (DATA_ATTR.test(name)) kept = value.length <= 120 ? identifier(value) : null;
      else if (TEXT_ATTRS.has(name)) kept = scrub(value, 300);
      else if (ARIA_CHOSEN.has(name)) kept = "false";
      else if (ARIA_DROP.has(name)) kept = null;
      // A link stays a link; where it went is not kept.
      else if (name === "href") kept = "#";
      // The only values kept: a button's own words, and the empty value that marks a placeholder option.
      else if (name === "value") {
        if (node.t === "input" && /^(submit|button|reset)$/.test(type)) kept = scrub(value, 100);
        else if (node.t === "option" && value === "") kept = "";
      }
      if (kept !== null) out.push(` ${name}="${escapeHtml(kept)}"`);
    }
    const style = styleOf(node.t, node.s);
    if (style) out.push(` style="${style}"`);
    if (node.s?.star) out.push(' data-alib-star=""');
    if (node.s?.frame) out.push(` data-alib-frame="${node.s.frame}"`);
    return out.join("");
  };

  const walk = (node: FormNode, inOption: boolean, inQuestion: boolean, prose: { left: number } | null, depth: number): string => {
    let tag = node.t.toLowerCase();
    if (!TAG_RE.test(tag) || DROP_TAGS.has(tag) || depth > 60) return "";
    const attrs = node.a ?? {};
    const marker = `${attrs.class ?? ""} ${attrs["data-automation-id"] ?? ""}`;
    if (SHOWN_VALUE.test(marker) && !holdsControl(node)) return "";
    // A frame is only noted: its address is never kept.
    if (tag === "iframe") return `<iframe${attributes({ ...node, a: {} })}></iframe>`;
    if (VOID.has(tag)) return `<${tag}${attributes(node)}>`;
    if (!tag) tag = "div";
    const option = inOption || tag === "option" || attrs.role === "option";
    const question = inQuestion || QUESTION_TAGS.has(tag) || attrs.role === "option" || QUESTION_MARK.test(marker);
    const budget = prose ?? (question || holdsControl(node) ? null : { left: limits.prose });
    // What a user typed lives in these, whatever the reader saw.
    const editable = tag === "textarea" || ("contenteditable" in attrs && attrs.contenteditable !== "false") || attrs.role === "textbox";
    const text = (value: string): string => {
      const out = words(value, question ? 2000 : limits.text, option);
      if (!budget || question) return escapeHtml(out);
      const cut = out.slice(0, Math.max(0, budget.left));
      budget.left -= cut.length;
      return escapeHtml(cut);
    };
    let options = 0;
    const children = (list: (FormNode | string)[] | undefined): string =>
      (list ?? [])
        .map((child) => {
          if (typeof child === "string") return editable ? "" : text(child);
          if (editable) return "";
          if (child.t === "option" && ++options > limits.options) return "";
          return walk(child, option, question, budget, depth + 1);
        })
        .join("");
    const shadow = node.shadow ? `<template shadowrootmode="open">${children(node.shadow)}</template>` : "";
    const body = `${shadow}${children(node.c)}`;
    // The parser drops one newline straight after these.
    return `<${tag}${attributes(node)}>${body}</${tag}>`;
  };

  const { body } = raw;
  const inner = body.t === "body" ? walk(body, false, false, null, 0) : `<body>${walk(body, false, false, null, 0)}</body>`;
  return `<!doctype html>\n<html><head><meta charset="utf-8"><title>${escapeHtml(scrub(raw.title, 200))}</title></head>${inner}</html>\n`;
}

/** The sanitized page. Null = not a form tree, or too big to keep whole (a cut-off form would mislead). */
export function sanitizeFormCopy(rawInput: unknown, known: KnownValues): string | null {
  const parsed = rawFormSchema.safeParse(rawInput);
  if (!parsed.success) return null;
  for (const limits of [{ text: 600, prose: 600, options: 400 }, { text: 150, prose: 120, options: 60 }]) {
    const html = serialize(parsed.data, known, limits);
    if (new TextEncoder().encode(html).length <= MAX_FORM_COPY_BYTES) return copyProblems(html).length === 0 ? html : null;
  }
  return null;
}

// ---------- refusing ----------

const EMAIL = /[\w.+-]+(@|%40)[\w-]+(\.[\w-]+)*\.[a-z]{2,}/i;
const PHONE = /(?<![\w-])(\+\d[\d\s().-]{7,}\d|\(\d{3}\)\s?\d{3}[\s.-]?\d{4}|\d{3}[\s.-]\d{3}[\s.-]\d{4})(?![\w-])/;

/** Why this page must not be in the library. Empty = fine. Used on the way out and again on import. */
export function copyProblems(html: string): string[] {
  const problems: string[] = [];
  const tags = html.match(/<[a-zA-Z][^>]*>/g) ?? [];
  const has = (re: RegExp) => tags.some((t) => re.test(t));
  if (/<script\b/i.test(html)) problems.push("a script");
  if (/<(style|link|object|embed|base|img|svg)\b/i.test(html)) problems.push("a style, link or media element");
  if (has(/^<meta\b(?! charset="utf-8">$)/i)) problems.push("a meta element");
  // Attribute values are escaped, so these can only be real attributes.
  const bare = tags.map((t) => t.replace(/="[^"]*"/g, '=""')).join("");
  if (/\son[a-z]+\s*=/i.test(bare)) problems.push("an event handler");
  if (/\s(src|srcdoc|srcset|action|formaction|data-src)\s*=/i.test(bare)) problems.push("an address");
  if (/javascript:/i.test(html)) problems.push("a javascript: address");
  if (has(/\shref="(?!#")/i)) problems.push("a link address");
  if (has(/\s(checked|selected)(\s|=|>)/i)) problems.push("a chosen option");
  if (tags.some((t) => /\svalue="[^"]+"/i.test(t) && !/\stype="(submit|button|reset)"/i.test(t))) problems.push("a filled value");
  if (/<textarea\b[^>]*>(?!<\/textarea>)/i.test(html)) problems.push("text in a text box");
  if (EMAIL.test(html)) problems.push("an email address");
  // Text and attribute values, without the positions we wrote ourselves.
  if (PHONE.test(html.replace(/\sstyle="[^"]*"/g, ""))) problems.push("a phone number");
  return problems;
}
