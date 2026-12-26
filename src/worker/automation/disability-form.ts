/**
 * Which "Name" / "Date" boxes belong to the voluntary disability form (CC-305): its wording is in a box around them that
 * holds no contact or upload field, or in the heading just above them. Read-only; a failed read finds none.
 */
import { disabilityBox, type DisabilityBox } from "@/domain/disability-signature";
import type { PageLike } from "./types";

/** In-page; self-contained. */
export function inDisabilityForm(arg: { selectors: string[] }): boolean[] {
  const WORDING = /cc[\s-]?305|voluntary self[\s-]?identification of disability/i;
  const OTHER = 'input[type="email"], input[type="tel"], input[type="file"]';
  return arg.selectors.map((selector) => {
    const el = document.querySelector(selector);
    if (!el) return false;
    for (let box = el.parentElement, i = 0; box && i < 8 && !/^(BODY|HTML|FORM|MAIN)$/.test(box.tagName); box = box.parentElement, i += 1) {
      if (box.querySelector(OTHER)) break;
      if (WORDING.test(box.textContent || "")) return true;
    }
    const before = (node: Element) => Boolean(node.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
    const headings = Array.from(document.querySelectorAll('h1, h2, h3, h4, h5, h6, legend, [role="heading"]')).filter(before);
    const heading = headings[headings.length - 1];
    if (!heading || !WORDING.test(heading.textContent || "")) return false;
    return !Array.from(document.querySelectorAll(OTHER)).some((other) => before(other) && Boolean(heading.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING));
  });
}

export async function findDisabilityBoxes(page: PageLike, fields: readonly { selector: string; label: string }[]): Promise<Map<string, DisabilityBox>> {
  const named = fields.flatMap((f) => {
    const box = disabilityBox(f.label);
    return box ? [{ selector: f.selector, box }] : [];
  });
  if (named.length === 0) return new Map();
  const inside: unknown = await page.evaluate(inDisabilityForm, { selectors: named.map((n) => n.selector) }).catch(() => []);
  return new Map(named.flatMap((n, i): [string, DisabilityBox][] => (Array.isArray(inside) && inside[i] === true ? [[n.selector, n.box]] : [])));
}
