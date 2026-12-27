/**
 * "Scroll to this field", asked by the user during their wait. It finds the field among the adapter's own fields, scrolls
 * it into view and reads where it is. No click, key, focus or write of any kind.
 */
import type { FieldFocusOutcome } from "@/domain/field-focus";
import { reportLabelKey } from "@/domain/fill-recheck";
import type { FixTarget } from "./field-fix";
import type { PageLike } from "./types";

/**
 * Runs inside the page, so it is self-contained (every adapter's enumeration, run just before, installs the `__name` shim). The position is in screen pixels: the window's place on the screen plus
 * the browser's own toolbar above the page, plus the element's place in the page.
 */
export function scrollToInPage(arg: { selectors: string[] }): { x: number; y: number; width: number; height: number; password: boolean } | null {
  const dom = (window as Window & { __applyosDom?: { first(selector: string): HTMLElement | null } }).__applyosDom;
  const find = (selector: string): Element | null => {
    try {
      return dom ? dom.first(selector) : document.querySelector(selector);
    } catch {
      return null;
    }
  };
  let el: Element | null = null;
  for (const selector of arg.selectors) if ((el = find(selector))) break;
  if (!el) return null;
  const password = el.matches('input[type="password"]') || el.querySelector('input[type="password"]') !== null;
  // A hidden control (a styled upload or radio) is shown by what wraps it, but never by a whole page section.
  const drawn = (e: Element) => {
    const r = e.getBoundingClientRect();
    return r.width >= 8 && r.height >= 8 && getComputedStyle(e).visibility !== "hidden";
  };
  for (let i = 0; i < 4 && el && !drawn(el); i += 1) el = el.parentElement;
  if (!el || !drawn(el) || el.getBoundingClientRect().height > window.innerHeight) return null;
  el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  const r = el.getBoundingClientRect();
  const side = Math.max(0, (window.outerWidth - window.innerWidth) / 2);
  const top = Math.max(0, window.outerHeight - window.innerHeight - side);
  return { x: window.screenX + side + r.x, y: window.screenY + top + r.y, width: r.width, height: r.height, password };
}

export async function focusField(label: string, on: { page: PageLike; targets(): Promise<FixTarget[]> }): Promise<FieldFocusOutcome> {
  try {
    const targets = await on.targets();
    const matches = targets.filter((t) => reportLabelKey(t.label) === label);
    const [target] = matches;
    // Two fields with one label cannot be told apart, so neither is guessed.
    if (matches.length === 1 && target) {
      const at = await on.page.evaluate(scrollToInPage, { selectors: [target.selector ?? "", ...(target.optionSelectors ?? [])].filter((s) => s !== "") });
      if (at) return { status: "FOUND", rect: { x: at.x, y: at.y, width: at.width, height: at.height }, password: at.password };
    }
    return { status: "NOT_FOUND", present: targets.map((t) => reportLabelKey(t.label)) };
  } catch {
    return { status: "NOT_FOUND" };
  }
}
