import {
  isFailureOutcome,
  isSnapshotSensitive,
  MAX_SNAPSHOTS_PER_RUN,
  scrubSnapshot,
  scrubSnapshotLabel,
  type KnownValues,
  type SnapshotNode,
} from "@/domain/failure-snapshot";
import { installDom, type DomWindow } from "./generic/dom";
import type { AutomationLog, FailedField, PageLike } from "./types";

/** One read-only look at a failed field's structure. Never clicks, types or reads a value. */

/** Runs inside the page: self-contained. Returns the field's container as a plain tree, or null. */
export function captureFieldStructure(arg: { selector: string }): SnapshotNode | null {
  const dom = typeof window === "undefined" ? undefined : (window as DomWindow).__applyosDom;
  let root: Element | null = dom ? dom.first(arg.selector) : document.querySelector(arg.selector);
  if (!root) return null;
  // Up to the field's own wrapper: never past the point where a second control comes in.
  for (let i = 0; i < 4; i++) {
    const parent: Element | null = dom ? dom.up(root) : root.parentElement;
    if (!parent || /^(BODY|HTML|FORM|MAIN)$/.test(parent.tagName)) break;
    const query = "input:not([type=hidden]),select,textarea,[role=combobox]";
    const controls: Element[] = dom ? dom.all(query, parent) : Array.from(parent.querySelectorAll(query));
    const names = new Set<unknown>();
    controls.forEach((c) => names.add(c.getAttribute("name") || c));
    if (names.size > 1) break;
    root = parent;
    if (parent.tagName === "FIELDSET") break;
  }
  const allowed = ["role", "type", "class", "data-automation-id", "id", "for", "name", "multiple", "required", "contenteditable"];
  // Where a chosen or typed value is shown back.
  const shown = /single-?value|multi-?value|selected|pill|chip|token|file-?name|uploaded|preview/i;
  const stateAria = /^aria-(checked|selected|pressed|valuenow|valuetext|activedescendant)$/;
  let budget = 400;
  const walk = (el: Element, textual: boolean, depth: number): SnapshotNode | null => {
    const tag = el.tagName.toLowerCase();
    if (budget <= 0 || depth > 14 || tag === "script" || tag === "style" || tag === "svg" || tag === "iframe") return null;
    if (tag === "input" && (el.getAttribute("type") || "").toLowerCase() === "hidden") return null;
    const marker = `${el.getAttribute("class") || ""} ${el.getAttribute("data-automation-id") || ""}`;
    if (el.hasAttribute("aria-live") || shown.test(marker)) return null;
    budget -= 1;
    const attrs: Record<string, string> = {};
    for (const a of Array.from(el.attributes)) {
      const name = a.name.toLowerCase();
      if (allowed.includes(name) || (name.startsWith("aria-") && !stateAria.test(name))) attrs[name] = a.value.slice(0, 200);
    }
    const role = el.getAttribute("role") || "";
    const typed = tag === "textarea" || el.hasAttribute("contenteditable") || role === "textbox" || role === "combobox";
    // A dropdown button shows the current choice as its text.
    const opener = el.hasAttribute("aria-haspopup") || el.hasAttribute("aria-expanded");
    // Text is kept only where the page writes its questions and choices.
    const here =
      !typed && !opener &&
      (textual || /^(label|legend|option|button|h[1-6])$/.test(tag) || role === "option" || /label|legend|question|description/i.test(marker));
    let text = "";
    if (here) {
      for (const n of dom ? dom.nodes(el) : Array.from(el.childNodes)) if (n.nodeType === 3) text += n.textContent || "";
      text = text.trim().slice(0, 400);
    }
    const children: SnapshotNode[] = [];
    if (tag !== "textarea" && !el.hasAttribute("contenteditable")) {
      for (const child of dom ? dom.children(el) : Array.from(el.children)) {
        const node = walk(child, here, depth + 1);
        if (node) children.push(node);
      }
    }
    return { tag, attrs, ...(text ? { text } : {}), children };
  };
  return walk(root, false, 0);
}

export interface FailureRecord {
  ats: string;
  host: string;
  label: string;
  kind: string;
  outcome: string;
  structure: SnapshotNode;
}

/** The fillers' `ctx.snapshot`: keeps at most `MAX_SNAPSHOTS_PER_RUN`, one per field, and never throws. */
export function createFailureCapture(deps: {
  page: PageLike;
  ats: string;
  known: KnownValues;
  save: (record: FailureRecord) => Promise<void>;
  log: AutomationLog;
}): (field: FailedField) => Promise<void> {
  const seen = new Set<string>();
  let kept = 0;
  return async (field) => {
    if (kept >= MAX_SNAPSHOTS_PER_RUN || !isFailureOutcome(field.outcome) || isSnapshotSensitive(field.label)) return;
    const label = scrubSnapshotLabel(field.label, deps.known);
    const key = `${label}|${field.kind}|${field.outcome}`;
    if (seen.has(key)) return;
    seen.add(key);
    try {
      const url = deps.page.url();
      // tsx/esbuild may wrap inner functions in __name(), which the page does not have.
      await deps.page.evaluate(() => {
        const g = globalThis as { __name?: (f: unknown) => unknown };
        g.__name ??= (f) => f;
      }, undefined);
      await deps.page.evaluate(installDom, undefined);
      const raw: unknown = await deps.page.evaluate(captureFieldStructure, { selector: field.selector });
      const structure = scrubSnapshot(raw, deps.known);
      if (!structure) return;
      const host = URL.canParse(url) ? new URL(url).hostname : "unknown-host";
      await deps.save({ ats: deps.ats, host, label, kind: field.kind.slice(0, 40), outcome: field.outcome.slice(0, 60), structure });
      kept += 1;
    } catch (e) {
      // Diagnostics only: the run goes on. The name, never the message (it can quote the page).
      deps.log("failure_snapshot.failed", { errName: e instanceof Error ? e.name : "unknown" });
    }
  };
}
