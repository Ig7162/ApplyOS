/**
 * The description under each question (hint, description block, aria-describedby), read in one extra look after the
 * fields. Read-only. A failed read leaves the fields as they were.
 */
import { z } from "zod";
import { HELP_MAX } from "@/domain/field-help";

/** Runs in the page: self-contained. */
export function readFieldHelp(arg: { selectors: string[]; max: number }): string[] {
  const find = (root: Document | ShadowRoot, selector: string): Element | null => {
    const hit = root.querySelector(selector);
    if (hit) return hit;
    for (const el of Array.from(root.querySelectorAll("*"))) {
      const inner = el.shadowRoot ? find(el.shadowRoot, selector) : null;
      if (inner) return inner;
    }
    return null;
  };
  const text = (el: Element): string => (el.textContent || "").replace(/\s+/g, " ").trim();
  const CONTROLS = 'input:not([type="hidden"]):not([tabindex="-1"]), textarea, select';
  const DESCRIBES = '[class*="description" i], [class*="help" i], [class*="hint" i]';
  const notHelp = (el: Element): boolean =>
    el.getAttribute("role") === "alert" || el.getAttribute("aria-live") !== null || /error|invalid|counter|char-?count/i.test((el.getAttribute("class") || "") + " " + (el.id || ""));
  const questionOf = (el: Element): string => el.getAttribute("name") || el.id;

  return arg.selectors.map((selector) => {
    let field: Element | null = null;
    try {
      field = find(document, selector);
    } catch {
      return "";
    }
    if (!field || field.getAttribute("type") === "file") return "";
    const found: Element[] = [];
    const root = field.getRootNode() as Document | ShadowRoot;
    const control = field.matches(CONTROLS) ? field : field.querySelector(CONTROLS);
    for (const id of ((control && control.getAttribute("aria-describedby")) || "").split(/\s+/)) {
      const node = id ? root.getElementById(id) : null;
      if (node) found.push(node);
    }
    // Upwards while the block still holds this one question only.
    let up: Element | null = field;
    for (let i = 0; i < 5 && up && !up.matches("form, body"); i += 1) {
      const others = Array.from(up.querySelectorAll(CONTROLS));
      if (new Set(others.map(questionOf)).size > 1) break;
      for (const node of Array.from(up.querySelectorAll(DESCRIBES))) {
        if (!node.querySelector("input, textarea, select, label, button")) found.push(node);
      }
      up = up.parentElement;
    }
    const parts: string[] = [];
    for (const node of found) {
      const t = notHelp(node) ? "" : text(node);
      if (t.length > 3 && !parts.some((p) => p.indexOf(t) >= 0)) parts.push(t);
    }
    return parts.join(" ").slice(0, arg.max);
  });
}

type Evaluates = { evaluate(fn: (arg: { selectors: string[]; max: number }) => string[], arg: { selectors: string[]; max: number }): Promise<unknown> };

const helpSchema = z.array(z.string().max(HELP_MAX));

export async function withFieldHelp<T extends { selector: string; label: string; help?: string | undefined }>(page: unknown, fields: T[]): Promise<T[]> {
  if (fields.length === 0) return fields;
  let read: string[];
  try {
    const parsed = helpSchema.safeParse(await (page as Evaluates).evaluate(readFieldHelp, { selectors: fields.map((f) => f.selector), max: HELP_MAX }));
    if (!parsed.success || parsed.data.length !== fields.length) return fields;
    read = parsed.data;
  } catch {
    return fields;
  }
  return fields.map((f, i) => {
    const help = read[i];
    return help && help !== f.label ? { ...f, help } : f;
  });
}
