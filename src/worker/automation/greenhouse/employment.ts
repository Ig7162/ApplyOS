/** In-page half of the employment section's "Add another". Read-only apart from the mark. */

export const EMPLOYMENT_ADD_SELECTOR = '[data-applyos-add="employment"]';

/**
 * Marks the ONE "Add another" control of the employment section: the nearest box around the first company-name input
 * that holds such a control and no education input. Two candidates, a submit button or a real link = none.
 * Self-contained: it runs in the page.
 */
export function tagEmploymentAdd(): boolean {
  for (const old of Array.from(document.querySelectorAll("[data-applyos-add]"))) old.removeAttribute("data-applyos-add");
  const first = document.querySelector('input[id="company-name-0"]');
  for (let box = first ? first.parentElement : null; box && box.tagName !== "FORM" && box !== document.body; box = box.parentElement) {
    if (box.querySelector('[id^="school--"], [id^="degree--"], [id^="discipline--"]')) return false;
    const found = (Array.from(box.querySelectorAll('button, a, [role="button"]')) as HTMLElement[]).filter((el) =>
      /^\+? ?add another( employment| position| job)?$/i.test((el.textContent || "").replace(/\s+/g, " ").trim()),
    );
    if (found.length === 0) continue;
    const el = found[0]!;
    const href = el.getAttribute("href") || "";
    const inert = href === "" || href === "#" || /^javascript:\s*(void\(0\))?;?$/i.test(href);
    // A <button> with no type inside a form submits it: only a declared type="button" (or a non-button) is pressed.
    const sends = el.tagName === "BUTTON" && (el.getAttribute("type") || "").toLowerCase() !== "button";
    if (found.length !== 1 || !inert || sends) return false;
    el.setAttribute("data-applyos-add", "employment");
    return true;
  }
  return false;
}
