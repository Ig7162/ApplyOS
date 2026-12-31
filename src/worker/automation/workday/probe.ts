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
    // Without the usual wrapper: the widest box that holds this date's parts and no second month, day or year.
    let wrapper = el.closest('[data-automation-id="dateInputWrapper"]');
    if (!wrapper) {
      wrapper = el;
      for (let box = el.parentElement; box && box !== document.documentElement; box = box.parentElement) {
        const names = Array.from(box.querySelectorAll('input[data-automation-id^="dateSection"][data-automation-id$="-input"]'), (i) => i.getAttribute("data-automation-id"));
        if (new Set(names).size !== names.length) break;
        wrapper = box;
        if (/^formField/.test(box.getAttribute("data-automation-id") || "")) break;
      }
    }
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

/** What one date part holds: the input's own value, what it announces, and the number drawn beside it. */
export function readDatePart(arg: { selector: string }): unknown {
  const el = document.querySelector<HTMLInputElement>(arg.selector);
  if (!el) return { value: "", valuenow: "", valuetext: "", display: "" };
  const id = (el.getAttribute("data-automation-id") || "").replace(/-input$/, "-display");
  let display: Element | null = null;
  // The nearest box that has this part's display: never another date's.
  for (let box = el.parentElement, i = 0; box && !display && i < 3; box = box.parentElement, i += 1) display = box.querySelector(`[data-automation-id="${id}"]`);
  return {
    value: el.value.slice(0, 20),
    valuenow: (el.getAttribute("aria-valuenow") || "").slice(0, 20),
    valuetext: (el.getAttribute("aria-valuetext") || "").slice(0, 20),
    display: (display?.textContent || "").slice(0, 20),
  };
}

/** Tags what shows where a date part is (the input, or what is drawn over it in its own box); null if something else does. */
export function tagDateSpot(arg: { selector: string }): unknown {
  const el = document.querySelector(arg.selector);
  if (!el) return null;
  for (const old of Array.from(document.querySelectorAll("[data-applyos-wd-hit]"))) old.removeAttribute("data-applyos-wd-hit");
  const id = el.getAttribute("data-automation-id") || "";
  const section = el.parentElement;
  if (!section) return null;
  const drawn = section.querySelector(`[data-automation-id="${id.replace(/-input$/, "-display")}"]`) || el;
  drawn.scrollIntoView({ block: "center" });
  const r = drawn.getBoundingClientRect();
  const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
  if (!hit || !section.contains(hit) || hit.closest('a, button, [role="button"]')) return null;
  hit.setAttribute("data-applyos-wd-hit", "1");
  return '[data-applyos-wd-hit="1"]';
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
  const nothing = /^no (items|results|matches)( found)?\.?$/i;
  for (const el of options) {
    const text = clean(el.textContent).slice(0, 400);
    if (nothing.test(text)) continue;
    if (!text || /^(select|choose)( one)?$/i.test(text) || el.closest('a, [type="submit"]')) continue;
    el.setAttribute("data-applyos-opt", String(texts.length));
    texts.push(text);
  }
  const noItems = texts.length === 0 && pick('[data-automation-id="activeListContainer"], [role="listbox"]').some((el) => /^no (items|results|matches)/i.test(clean(el.textContent)));
  return { texts, noItems };
}

/**
 * Does an option list float over the page? Lists drawn inside a question are the question's own. `selector`: the box
 * about to be used, whose list is wanted while it has the focus.
 */
export function popupOpen(arg: { selector: string | null }): boolean {
  if (arg.selector && document.activeElement && document.activeElement === document.querySelector(arg.selector)) return false;
  return Array.from(document.querySelectorAll('[data-automation-id="activeListContainer"], [role="listbox"]')).some((el) => {
    if (el.closest('[data-automation-id^="formField"], [data-automation-id="selectedItemList"]')) return false;
    const box = el.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && window.getComputedStyle(el).visibility !== "hidden";
  });
}

/** Tags a heading that does nothing when clicked and has nothing over it, to take a floating list away; null without one. */
export function tagNeutralSpot(): string | null {
  for (const old of Array.from(document.querySelectorAll("[data-applyos-neutral]"))) old.removeAttribute("data-applyos-neutral");
  for (const el of Array.from(document.querySelectorAll("h1, h2, h3, h4"))) {
    if (el.closest('a, button, label, summary, [role="button"], [role="link"], [role="listbox"], [role="dialog"], [onclick], [tabindex]:not([tabindex="-1"])') || el.querySelector("a, button, input")) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4 || r.top < 0 || r.left < 0 || r.bottom > window.innerHeight || r.right > window.innerWidth) continue;
    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    if (!hit || !(hit === el || el.contains(hit))) continue;
    el.setAttribute("data-applyos-neutral", "1");
    return '[data-applyos-neutral="1"]';
  }
  return null;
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
