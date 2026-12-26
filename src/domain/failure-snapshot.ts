/**
 * The STRUCTURE of a field that could not be filled, so a test fixture can be written for it. Pure. Page text is kept,
 * answers are not: nothing that is a value, and nothing equal to or holding what we know about the candidate. The scrub
 * here is the guarantee; the in-page capture only reduces what reaches it.
 */
import { z } from "zod";
import { DEMOGRAPHIC_RE, SECRET_RE } from "./fill-report";
import { isEeoLabel, normalizeLabel } from "./form-field-mapping";
import { isOneTimeCodeLabel, scrubLabel } from "./label-safety";
import { isPrivateScreeningLabel } from "./saved-screening";

export const MAX_SNAPSHOT_BYTES = 8 * 1024;
export const MAX_SNAPSHOTS_PER_RUN = 20;
export const SNAPSHOT_RETENTION_DAYS = 30;
const MAX_ATTR = 80;
const MAX_TEXT = 200;
const MAX_NODES = 400;

export interface SnapshotNode {
  tag: string;
  attrs?: Record<string, string> | undefined;
  text?: string | undefined;
  children?: SnapshotNode[] | undefined;
}

export const snapshotNodeSchema: z.ZodType<SnapshotNode> = z.lazy(() =>
  z.object({
    tag: z.string().max(40),
    attrs: z.record(z.string(), z.string()).optional(),
    text: z.string().max(5000).optional(),
    children: z.array(snapshotNodeSchema).max(MAX_NODES).optional(),
  }),
);

export const isFailureOutcome = (outcome: string): boolean => /^(DEGRADED:[A-Z_]+|NEEDS_HUMAN_MAPPER|NOT_STUCK|NO_OPTION)$/.test(outcome);

/** Fields whose very structure is not kept: self-identification, secrets, codes and visa or citizenship history. */
export function isSnapshotSensitive(label: string): boolean {
  const n = normalizeLabel(label);
  return (
    isEeoLabel(label) || DEMOGRAPHIC_RE.test(n) || SECRET_RE.test(n) || isOneTimeCodeLabel(label) || isPrivateScreeningLabel(label) ||
    /\b(gender|pronouns?|religio\w*|marital|pregnan\w*|transgender|disab\w*|veteran|military)\b/.test(n)
  );
}

export interface KnownValues {
  /** Name, email, phone, address, links, employers: removed wherever they appear. */
  identity: readonly string[];
  /** City and the like: removed everywhere but option texts, where a school or a place name is the page's own. */
  place: readonly string[];
}

const ATTRS: ReadonlySet<string> = new Set(["role", "type", "class", "data-automation-id", "id", "for", "name", "multiple", "required"]);
/** ARIA states that carry what was chosen or typed. */
const ARIA_VALUES: ReadonlySet<string> = new Set(["aria-checked", "aria-selected", "aria-pressed", "aria-valuenow", "aria-valuetext", "aria-activedescendant"]);
const URL_RE = /\b(?:https?|wss?|ftp|file|data|blob|mailto|tel):(?:\/\/)?([^\s/?#"'<>]*)[^\s"'<>]*|\bwww\.([^\s/?#"'<>]+)[^\s"'<>]*/gi;
const EMAIL_LIKE_RE = /[^\s"'<>]+(?:@|%40)[^\s"'<>]+\.[a-z]{2,}/gi;
const LONG_DIGITS_RE = /\d[\d\s().-]{5,}\d/g;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function knownPattern(values: readonly string[]): RegExp | null {
  const parts = [...new Set(values.map((v) => v.trim().toLowerCase()).filter((v) => v.length >= 2))]
    .sort((a, b) => b.length - a.length)
    // Two letters only as a whole word; longer values anywhere ("containing").
    .map((v) => (v.length < 3 ? `(?<![\\p{L}\\p{N}])${escapeRe(v)}(?![\\p{L}\\p{N}])` : escapeRe(v)));
  return parts.length > 0 ? new RegExp(parts.join("|"), "giu") : null;
}

/** Also used by form-copy.ts, so both kinds of stored page structure are scrubbed the same way. */
export function scrubber(known: KnownValues) {
  const identity = knownPattern(known.identity);
  const everything = knownPattern([...known.identity, ...known.place]);
  const phones = known.identity.map((v) => v.replace(/\D/g, "")).filter((d) => d.length >= 7).map((d) => d.slice(-7));
  return (value: string, max: number, option = false): string => {
    let s = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(URL_RE, (_, host: string | undefined, www: string | undefined) => {
      const h = host ?? www ?? "";
      return /@|%40/.test(h) || h === "" ? "[link]" : h;
    });
    s = scrubLabel(s.replace(EMAIL_LIKE_RE, "[email]"));
    s = s.replace(LONG_DIGITS_RE, (m) => (m.replace(/\D/g, "").length >= 7 || phones.some((p) => m.replace(/\D/g, "").endsWith(p)) ? "[number]" : m));
    const pattern = option ? identity : everything;
    if (pattern) s = s.replace(pattern, "[value]");
    s = s.replace(/\s+/g, " ").trim();
    return s.length > max ? s.slice(0, max) : s;
  };
}

const bytes = (v: unknown): number => new TextEncoder().encode(JSON.stringify(v)).length;

/** The scrubbed tree, cut breadth first to `MAX_SNAPSHOT_BYTES`. Null when the input is not a tree. */
export function scrubSnapshot(raw: unknown, known: KnownValues): SnapshotNode | null {
  const parsed = snapshotNodeSchema.safeParse(raw);
  if (!parsed.success) return null;
  const scrub = scrubber(known);

  const clean = (node: SnapshotNode, inOption: boolean): SnapshotNode | null => {
    const tag = node.tag.toLowerCase();
    if (!/^[a-z][a-z0-9-]{0,39}$/.test(tag) || tag === "script" || tag === "style") return null;
    const attrs = node.attrs ?? {};
    if (tag === "input" && attrs.type?.toLowerCase() === "hidden") return null;
    const option = inOption || tag === "option" || attrs.role === "option";
    const kept: Record<string, string> = {};
    for (const [name, value] of Object.entries(attrs)) {
      const key = name.toLowerCase();
      const allowed = ATTRS.has(key) || (/^aria-[a-z]+$/.test(key) && !ARIA_VALUES.has(key));
      if (allowed) kept[key] = scrub(value, MAX_ATTR, option);
    }
    // What a user typed lives in these, whatever the capture saw.
    const editable = tag === "textarea" || tag === "input" || "contenteditable" in attrs || attrs.role === "textbox";
    const text = !editable && node.text ? scrub(node.text, MAX_TEXT, option) : "";
    const children = editable ? [] : (node.children ?? []).flatMap((c) => clean(c, option) ?? []);
    return { tag, ...(Object.keys(kept).length > 0 ? { attrs: kept } : {}), ...(text ? { text } : {}), ...(children.length > 0 ? { children } : {}) };
  };

  const tree = clean(parsed.data, false);
  return tree ? prune(tree, MAX_SNAPSHOT_BYTES) : null;
}

/** Upper levels first, so the cut loses the deepest detail. */
function prune(tree: SnapshotNode, max: number): SnapshotNode {
  const shallow = (n: SnapshotNode): SnapshotNode => ({ tag: n.tag, ...(n.attrs ? { attrs: n.attrs } : {}), ...(n.text ? { text: n.text } : {}) });
  let root = shallow(tree);
  if (bytes(root) > max) root = { tag: tree.tag };
  // Each node costs its own JSON plus, at most, a comma and a new "children" wrapper.
  let size = bytes(root);
  const queue: Array<[SnapshotNode, SnapshotNode]> = [[tree, root]];
  for (let i = 0; i < queue.length; i++) {
    const [from, to] = queue[i] ?? [tree, root];
    for (const child of from.children ?? []) {
      const copy = shallow(child);
      const cost = bytes(copy) + 14;
      if (size + cost > max) return root;
      size += cost;
      (to.children ??= []).push(copy);
      queue.push([child, copy]);
    }
  }
  return root;
}

export const scrubSnapshotLabel = (label: string, known: KnownValues): string => scrubber(known)(label, 120);

// ---------- fixtures ----------

const VOID: ReadonlySet<string> = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** A snapshot as static HTML for a fake-DOM test fixture. */
export function snapshotToHtml(node: SnapshotNode, depth = 0): string {
  const pad = "  ".repeat(depth);
  const tag = /^[a-z][a-z0-9-]{0,39}$/.test(node.tag) && node.tag !== "script" && node.tag !== "style" ? node.tag : "div";
  const attrs = Object.entries(node.attrs ?? {})
    .filter(([k]) => /^[a-z][a-z0-9-]*$/.test(k) && !k.startsWith("on"))
    .map(([k, v]) => ` ${k}="${escapeHtml(v)}"`)
    .join("");
  if (VOID.has(tag)) return `${pad}<${tag}${attrs}>`;
  const text = node.text ? escapeHtml(node.text) : "";
  if (!node.children || node.children.length === 0) return `${pad}<${tag}${attrs}>${text}</${tag}>`;
  return [`${pad}<${tag}${attrs}>${text}`, ...node.children.map((c) => snapshotToHtml(c, depth + 1)), `${pad}</${tag}>`].join("\n");
}
