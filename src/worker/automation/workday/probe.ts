/**
 * In-page probes of Workday's widgets, by its data-automation-id conventions. Every function is self-contained (it runs
 * inside the page) and changes nothing but `data-applyos-*` marker attributes. Built against imitation markup.
 */

export type WidgetKind = "dropdown" | "prompt" | "date";

export function inspectWidget(arg: { selector: string }): unknown {
  const el = document.querySelector(arg.selector);
  if (!el) return { widget: null };
  if (el.tagName === "BUTTON" && el.getAttribute("aria-haspopup") === "listbox" && (el as HTMLButtonElement).type !== "submit") return { widget: "dropdown" };
  if (/^dateSection(Month|Day|Year)-input$/.test(el.getAttribute("data-automation-id") || "")) {
    const wrapper = el.closest('[data-automation-id="dateInputWrapper"]') || el.parentElement?.parentElement || el;
    const part = (name: string): string | null => {
      const input = wrapper.querySelector(`input[data-automation-id="dateSection${name}-input"]`);
      if (!input) return null;
      const marker = `${el.getAttribute("data-applyos-aid") || "d"}-${name}`;
      input.setAttribute("data-applyos-wd", marker);
      return `[data-applyos-wd="${marker}"]`;
    };
    return { widget: "date", month: part("Month"), day: part("Day"), year: part("Year") };
  }
  if (el.tagName === "INPUT" && el.closest('[data-automation-id="multiSelectContainer"], [data-automation-id="multiselectInputContainer"]')) return { widget: "prompt" };
  return { widget: null };
}

/** The open list's options, tagged data-applyos-opt. Chosen pills are never options. */
export function listWidgetOptions(arg: { selector: string; widget: "dropdown" | "prompt" }): unknown {
  const clean = (s: string | null | undefined): string => (s || "").replace(/\s+/g, " ").trim();
  for (const old of Array.from(document.querySelectorAll("[data-applyos-opt]"))) old.removeAttribute("data-applyos-opt");
  const shown = (el: Element): boolean => el.getClientRects().length > 0 && window.getComputedStyle(el).visibility !== "hidden";
  const chosen = (el: Element): boolean => el.closest('[data-automation-id="selectedItemList"], [data-automation-id="selectedItem"]') !== null;
  const pick = (selector: string, root: ParentNode = document) => Array.from(root.querySelectorAll(selector)).filter((el) => shown(el) && !chosen(el));
  let options: Element[] = [];
  if (arg.widget === "dropdown") {
    const controls = document.querySelector(arg.selector)?.getAttribute("aria-controls");
    const own = controls ? document.getElementById(controls) : null;
    options = pick('[role="option"]', own || document);
  } else {
    options = pick('[data-automation-id="promptOption"]');
    if (options.length === 0) options = pick('[data-automation-id="activeListContainer"] [role="option"]');
  }
  const texts: string[] = [];
  for (const el of options) {
    const text = clean(el.textContent).slice(0, 400);
    if (!text || /^(select|choose)( one)?$/i.test(text) || el.closest('a, [type="submit"]')) continue;
    el.setAttribute("data-applyos-opt", String(texts.length));
    texts.push(text);
  }
  const noItems = texts.length === 0 && pick('[data-automation-id="activeListContainer"], [role="listbox"]').some((el) => /^no (items|results|matches)/i.test(clean(el.textContent)));
  return { texts, noItems };
}

/** What the widget holds: the dropdown's button text, the prompt's pills and search box. */
export function widgetState(arg: { selector: string }): unknown {
  const clean = (s: string | null | undefined): string => (s || "").replace(/\s+/g, " ").trim();
  const el = document.querySelector(arg.selector);
  if (!el) return { text: "", pills: [], query: "" };
  const box = el.closest('[data-automation-id^="formField"]') || el.closest('[data-automation-id="multiSelectContainer"], [data-automation-id="multiselectInputContainer"]');
  const pills = box ? Array.from(box.querySelectorAll('[data-automation-id="selectedItem"]')).map((p) => clean((p.querySelector('[data-automation-id="promptOption"]') || p).textContent).slice(0, 400)) : [];
  return { text: clean(el.textContent).slice(0, 400), pills, query: el instanceof HTMLInputElement ? el.value.slice(0, 400) : "" };
}

/** May Enter be pressed in this prompt box? Only where it cannot submit a form. */
export function enterRunsSearchOnly(arg: { selector: string }): boolean {
  const el = document.querySelector(arg.selector);
  if (!(el instanceof HTMLInputElement) || !el.closest('[data-automation-id="multiSelectContainer"], [data-automation-id="multiselectInputContainer"]')) return false;
  const form = el.form;
  if (!form) return true;
  if (form.querySelector('button:not([type]), button[type="submit"], input[type="submit"], input[type="image"]')) return false;
  // A form with one text box submits on Enter even without a button.
  return form.querySelectorAll('input:not([type]), input[type="text"], input[type="email"], input[type="tel"]').length > 1;
}

/** Closes an open list by taking focus away; no key, no click. */
export function blurActive(): void {
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
}
