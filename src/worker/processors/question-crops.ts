/**
 * "Just the question": one small picture per field left to the user, taken at the handoff while the page is still there.
 * The one place for every filler: it goes through the handoff's own `focusField` (field-focus.ts, which only scrolls).
 * Read-only, bounded in time and number, and a failure never touches the run. Pictures are personal data: never log one.
 */
import type { Logger } from "pino";
import type { FieldFocusOutcome } from "@/domain/field-focus";
import type { FillReportEntry } from "@/domain/fill-report";
import { CROP_BANNED_TEXT, CROP_MAX_BYTES, cropAllowed, MAX_CROPS_PER_ATTEMPT } from "@/domain/question-crops";
import { newCropKey, type ObjectStorage } from "@/lib/storage";
import { withTimeout } from "../abort";
import type { PageLike } from "../automation/types";

export interface CropClip {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Runs in the page, self-contained. Turns the field's screen rectangle back into page pixels, widens it to the box that
 * holds the question and its control, and refuses (null) an area holding anything that must not be pictured.
 */
export function cropAreaInPage(arg: { rect: CropClip; banned: string }): CropClip | null {
  const side = Math.max(0, (window.outerWidth - window.innerWidth) / 2);
  const top = Math.max(0, window.outerHeight - window.innerHeight - side);
  const at = { x: arg.rect.x - window.screenX - side, y: arg.rect.y - window.screenY - top, width: arg.rect.width, height: arg.rect.height };
  const parentOf = (e: Element): Element | null => e.parentElement ?? ((e.getRootNode() as ShadowRoot).host ?? null);
  const controls = "input:not([type=hidden]):not([type=submit]):not([type=button]), textarea, select";
  let el = document.elementFromPoint(at.x + Math.min(at.width / 2, 20), at.y + Math.min(at.height / 2, 20));
  while (el?.shadowRoot) {
    const inner = el.shadowRoot.elementFromPoint(at.x + Math.min(at.width / 2, 20), at.y + Math.min(at.height / 2, 20));
    if (!inner || inner === el) break;
    el = inner;
  }
  let box: { x: number; y: number; width: number; height: number } | null = null;
  if (el) {
    const names = (e: Element) => new Set(Array.from(e.querySelectorAll<HTMLInputElement>(controls), (c) => c.name || c.id || c.tagName));
    let cur: Element = el;
    const own = names(cur.parentElement ?? cur);
    for (let up = parentOf(cur); up && up !== document.body && up !== document.documentElement; up = parentOf(up)) {
      const r = up.getBoundingClientRect();
      // Stops before the box takes in another question.
      if (r.height > 420 || r.width > 1000 || (own.size <= 1 && names(up).size > 1)) break;
      cur = up;
    }
    const r = cur.getBoundingClientRect();
    // Tall enough to hold the question above its control.
    if (r.height >= at.height + 16 && r.height <= 420 && r.width <= 1000) box = r;
  }
  const want = box
    ? { x: box.x - 12, y: box.y - 12, right: box.x + box.width + 12, bottom: box.y + box.height + 12 }
    : { x: at.x - 24, y: at.y - 96, right: at.x + at.width + 24, bottom: at.y + at.height + 48 };
  // A form's boxes are often far wider than their words, which would make the picture unreadably small on a phone.
  if (box && el) {
    let cur: Element | null = el;
    while (cur && cur.getBoundingClientRect().width < box.width - 1) cur = parentOf(cur);
    let right = at.x + at.width;
    const measure = (root: Element) => {
      if (root.matches(controls)) right = Math.max(right, root.getBoundingClientRect().right);
      for (const n of Array.from(root.childNodes)) {
        if (n.nodeType === 1) measure(n as Element);
        else if (n.nodeType === 3 && n.textContent?.trim()) {
          const range = document.createRange();
          range.selectNodeContents(n);
          right = Math.max(right, range.getBoundingClientRect().right);
        }
      }
    };
    if (cur) measure(cur);
    want.right = Math.min(want.right, right + 12);
  }
  want.right = Math.max(want.right, want.x + 320);
  const x = Math.max(0, Math.floor(want.x));
  const y = Math.max(0, Math.floor(want.y));
  const width = Math.min(window.innerWidth, Math.ceil(want.right)) - x;
  const height = Math.min(window.innerHeight, Math.ceil(want.bottom), y + 520) - y;
  if (width < 40 || height < 24) return null;

  const inside = (r: DOMRect) => r.width > 0 && r.height > 0 && r.right > x && r.left < x + width && r.bottom > y && r.top < y + height;
  const texts: string[] = [];
  let refused = false;
  const walk = (root: Document | ShadowRoot | Element) => {
    for (const e of Array.from(root.querySelectorAll("*"))) {
      if (e.shadowRoot) walk(e.shadowRoot);
      if (!inside(e.getBoundingClientRect())) continue;
      if (e.matches('input[type="password"], [autocomplete="one-time-code"], [class*="captcha" i], iframe[src*="captcha" i]')) refused = true;
      for (const n of Array.from(e.childNodes)) if (n.nodeType === 3 && n.textContent?.trim()) texts.push(n.textContent);
    }
  };
  walk(document);
  if (refused || new RegExp(arg.banned, "i").test(texts.join(" ").replace(/\s+/g, " "))) return null;
  return { x, y, width, height };
}

const FIELD_MS = 3000;
const TOTAL_MS = 10_000;

export async function captureQuestionCrops(d: {
  page: PageLike;
  focus: (label: string) => Promise<FieldFocusOutcome>;
  entries: readonly FillReportEntry[];
  storage: ObjectStorage;
  userId: string;
  applicationId: string;
  attempt: number;
  /** Labels already pictured in this attempt; the cap counts across pages. */
  taken: Set<string>;
  signal: AbortSignal;
  log: Logger;
  totalMs?: number;
}): Promise<number> {
  const shoot = d.page.screenshot?.bind(d.page);
  if (!shoot) return 0;
  const deadline = Date.now() + (d.totalMs ?? TOTAL_MS);
  let saved = 0;
  for (const entry of d.entries) {
    if (d.signal.aborted || d.taken.size >= MAX_CROPS_PER_ATTEMPT || Date.now() >= deadline) break;
    if (d.taken.has(entry.label) || !cropAllowed(entry)) continue;
    const bounded = <T>(work: Promise<T>) => withTimeout(work, Math.max(1, Math.min(FIELD_MS, deadline - Date.now())), "question crop");
    try {
      const found = await bounded(d.focus(entry.label));
      if (found.status !== "FOUND" || found.password) continue;
      const clip = await bounded(d.page.evaluate(cropAreaInPage, { rect: found.rect, banned: CROP_BANNED_TEXT }));
      if (!clip) continue;
      const image = await bounded(shoot({ type: "jpeg", quality: 60, fullPage: false, clip }));
      if (image.byteLength > CROP_MAX_BYTES || d.signal.aborted) continue;
      await d.storage.put(newCropKey(d.userId, d.applicationId, d.attempt, entry.label), image);
      d.taken.add(entry.label);
      saved += 1;
    } catch (e) {
      // The name only: an error can quote page text.
      d.log.debug({ errName: e instanceof Error ? e.name : "unknown" }, "question crop skipped");
    }
  }
  if (saved > 0) d.log.info({ saved }, "question.crops");
  return saved;
}
