import { z } from "zod";

/**
 * The page snapshot: ONE in-page evaluate reads the fields, the buttons / links / tabs, validation errors, iframes,
 * password and CAPTCHA markers. It changes nothing but `data-applyos-*` marker attributes. The result is page content, so it is
 * Zod-validated in the worker like any other untrusted input.
 */

export const MAX_FIELDS = 250;
export const MAX_CONTROLS = 120;

export const genericKindSchema = z.enum(["text", "textarea", "email", "tel", "url", "select", "radio", "yesno", "checkbox", "checkboxes", "combobox", "file", "unknown"]);
export type GenericKind = z.infer<typeof genericKindSchema>;

const fieldSchema = z.object({
  /** data-applyos-aid; "" on a read-only scan of an element that was never tagged. */
  aid: z.string().max(20),
  /** The nearest heading above it. */
  section: z.string().max(200).optional(),
  invalid: z.boolean().optional(),
  selector: z.string().max(100),
  kind: genericKindSchema,
  label: z.string().max(400),
  required: z.boolean(),
  filled: z.boolean(),
  options: z.array(z.string().max(400)).max(1000).optional(),
  optionSelectors: z.array(z.string().max(100)).max(500).optional(),
  multi: z.boolean().optional(),
  maxLength: z.number().int().positive().optional(),
  eeoSection: z.boolean().optional(),
  /** File inputs: what the text around the input says it is for. */
  zone: z.enum(["resume", "cover"]).optional(),
  /** File inputs: the accept attribute, and name + id. */
  accept: z.string().max(300).optional(),
  hint: z.string().max(200).optional(),
  /** dropdown / prompt / date: Workday's, for workday/actor.ts. datepicker / range / rating: generic/widgets.ts. */
  widget: z.enum(["dropdown", "prompt", "date", "datepicker", "range", "rating"]).optional(),
  /** The box's placeholder, and the validation message beside it. Page text: never log. */
  placeholder: z.string().max(200).optional(),
  error: z.string().max(200).optional(),
  /** The Workday "Work Experience N" / "Education N" panel the field is in (N counted from 1). */
  entry: z.object({ section: z.enum(["experience", "education"]), index: z.number().int().positive() }).optional(),
});
export type GenericField = z.infer<typeof fieldSchema>;

const controlSchema = z.object({
  aid: z.string().max(20),
  selector: z.string().max(100),
  role: z.enum(["button", "link", "tab"]),
  text: z.string().max(200),
  /** "submit" only for a control that would submit a form it belongs to. */
  type: z.enum(["submit", "button"]),
  /** An http(s) link that leaves this document; null otherwise. */
  href: z.string().max(4000).nullable(),
  region: z.enum(["main", "chrome", "cookie"]),
  section: z.string().max(200),
  /** The form it belongs to has fields on screen: a submit control there is that form's submit. */
  inForm: z.boolean(),
  disabled: z.boolean(),
});
export type PageControl = z.infer<typeof controlSchema>;

export const pageScanSchema = z.object({
  fields: z.array(fieldSchema).max(MAX_FIELDS),
  controls: z.array(controlSchema).max(MAX_CONTROLS),
  /** Visible validation messages. Page text, may quote what was typed: never log. */
  errors: z.array(z.string().max(200)).max(10),
  cookieBanner: z.boolean(),
  /** A heading says this is the page to check before sending. */
  reviewPage: z.boolean(),
  iframes: z.array(z.string().max(4000)).max(30),
  password: z.boolean(),
  captcha: z.boolean(),
  /** Workday only: which page of the application, how many entry panels it shows, and whether it is still loading. */
  step: z.enum(["my_information", "my_experience", "application_questions", "voluntary_disclosures", "self_identify", "review", "other"]).optional(),
  entries: z.object({ experience: z.number().int(), education: z.number().int() }).optional(),
  busy: z.boolean().optional(),
  /** Workday only: a sign-in wall that shows social buttons and "Sign in with email" before any password box. */
  emailSignIn: z.boolean().optional(),
});
export type PageScan = z.infer<typeof pageScanSchema>;

/** Self-contained: it runs inside the page. */
export function scanPage(arg: { tag: boolean; max: number; maxControls: number; workday?: boolean }): unknown {
  const wd = arg.workday === true;
  const CONTROLS = 'input, select, textarea, [contenteditable=""], [contenteditable="true"], [role="combobox"], [role="listbox"], [role="radiogroup"], [role="checkbox"], button[aria-pressed], button[aria-label*="star" i], button[aria-label*="out of" i]' + (wd ? ', button[aria-haspopup="listbox"]' : "");
  const NATIVE = "input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=reset]):not([type=image]), select, textarea";
  const all = (sel: string, root: ParentNode = document): HTMLElement[] => Array.from(root.querySelectorAll<HTMLElement>(sel));
  const clean = (s: string | null | undefined): string => (s || "").replace(/\s+/g, " ").trim();
  const attr = (el: Element, n: string): string => el.getAttribute(n) || "";

  /** Text of a node without the text of controls, menus and scripts inside it. */
  const textOf = (node: Node | null): string => {
    if (!node) return "";
    const parts: string[] = [];
    const walk = (n: Node, depth: number) => {
      if (n.nodeType === 3) parts.push(n.textContent || "");
      if (n.nodeType !== 1 || depth > 12) return;
      const e = n as Element;
      if (/^(SELECT|INPUT|TEXTAREA|BUTTON|SCRIPT|STYLE|NOSCRIPT|SVG)$/i.test(e.tagName) || e.getAttribute("role") === "listbox") return;
      for (const c of Array.from(e.childNodes)) walk(c, depth + 1);
    };
    walk(node, 0);
    return clean(parts.join(" "));
  };
  const byIds = (ids: string): string => clean(ids.split(/\s+/).filter(Boolean).map((id) => clean(document.getElementById(id)?.textContent)).join(" "));
  /** An aria-labelledby chain: parts that are only a role or a menu's placeholder are dropped, references are followed. */
  const labelledBy = (el: Element, depth = 0): string =>
    clean(
      attr(el, "aria-labelledby").split(/\s+/).filter(Boolean).map((id) => {
        const ref = document.getElementById(id);
        if (!ref || ref === el) return "";
        const own = clean(ref.textContent) || clean(attr(ref, "aria-label"));
        const t = own || (depth < 2 ? labelledBy(ref, depth + 1) : "");
        return generic(t) ? "" : t;
      }).join(" "),
    );

  const shown = (el: Element): boolean => {
    for (let e: Element | null = el; e; e = e.parentElement) {
      const st = window.getComputedStyle(e);
      if (st.display === "none" || st.visibility === "hidden" || e.hasAttribute("hidden")) return false;
    }
    return el.getClientRects().length > 0;
  };
  const offScreen = (el: Element): boolean => {
    const r = el.getBoundingClientRect();
    return r.right + window.scrollX <= 0 || r.bottom + window.scrollY <= 0;
  };
  const transparent = (el: Element): boolean => {
    for (let e: Element | null = el; e; e = e.parentElement) if (window.getComputedStyle(e).opacity === "0") return true;
    return false;
  };
  const inCookieBanner = (el: Element): boolean => {
    for (let e: Element | null = el; e && e !== document.body && e !== document.documentElement; e = e.parentElement) {
      if (/cookie|onetrust|cc-window|cc-banner|cky-|truste|cookiebot/i.test(`${e.id} ${attr(e, "class")} ${attr(e, "aria-label")}`)) return true;
      if (/dialog/.test(attr(e, "role")) && /\bcookies?\b/i.test(e.textContent || "") && !e.querySelector("input[type=file], textarea")) return true;
    }
    return false;
  };
  const inChrome = (el: Element): boolean => el.closest('nav, header, footer, [role="search"], [role="navigation"]') !== null;
  const isCombo = (el: Element): boolean =>
    el.tagName === "INPUT" && (attr(el, "role") === "combobox" || /^(list|both)$/.test(attr(el, "aria-autocomplete")) || attr(el, "aria-haspopup") === "listbox");

  const labelElements = (el: Element): Element[] => Array.from((el as HTMLInputElement).labels || []);
  /** An input's name or id shown as text ("multiQuestionAnswer2002462") says nothing about the question. */
  const machine = (t: string): boolean => !/\s/.test(t) && /[A-Za-z]/.test(t) && (/\d{4,}/.test(t) || /^[a-z]+(?:[A-Z][a-z]*)+[_-]?\d+$/.test(t) || random(t));
  /** A generated id ("SyQErh5BOd"): one long token mixing both cases with digits, or with no vowel at all. */
  const random = (t: string): boolean => {
    const bare = t.replace(/[\s*\u2731:]+$/, "");
    if (!/^[A-Za-z0-9_-]{8,}$/.test(bare)) return false;
    return (/[a-z]/.test(bare) && /[A-Z]/.test(bare) && /\d/.test(bare)) || (/[A-Za-z]/.test(bare) && !/[aeiouy]/i.test(bare));
  };
  /** A role, a tag, a menu's placeholder or an uploader's status says nothing about the question either. */
  const generic = (t: string): boolean => {
    const n = t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    return (
      /^(text ?box|text|input|field|button|combo ?box|list ?box|drop ?down|(please )?(select|choose)( one| an option| a value| from the list)?( required)?|required|search( here)?|start typing( to search)?|type (here|to search)|enter (text|value))$/.test(n) ||
      /^(total )?\d+ files? selected$|^no file (chosen|selected)$|^drag( and)? drop\b/.test(n)
    );
  };
  const readable = (...texts: string[]): string => texts.find((t) => t !== "" && !machine(t) && !generic(t)) || "";
  const directLabel = (el: Element): string =>
    readable(clean(labelElements(el).map(textOf).join(" ")), clean(attr(el, "aria-label")), labelledBy(el));
  /** The machine id a field was labelled with: the last resort. Never a generated one. */
  const rawLabel = (el: Element): string => {
    const t = clean(labelElements(el).map(textOf).join(" ")) || clean(attr(el, "aria-label"));
    return generic(t) || random(t) ? "" : t;
  };
  /** An option's own words name a choice, never the question. */
  const optionWord = (t: string): boolean => /^(yes|no|true|false|n\/?a)[\s*\u2731]*$/i.test(t);
  const OTHER_FIELDS = `${NATIVE}, [role="combobox"], [role="textbox"], [contenteditable="true"]`;
  const holdsOthers = (box: Element, own: Element[]): boolean =>
    all(OTHER_FIELDS, box).some((c) => !own.some((o) => o === c || o.contains(c) || c.contains(o)));

  /** Legend, heading or text just before the element; never climbs into a container that holds other fields. */
  const nearbyText = (start: Element, own: Element[]): string => {
    let el: Element | null = start;
    for (let depth = 0; el && el !== document.body && depth < 4; depth += 1) {
      for (let s: Element | null = el.previousElementSibling; s; s = s.previousElementSibling) {
        if (s.matches(CONTROLS) || s.querySelector(CONTROLS)) break;
        const t = textOf(s);
        if (t && t.length <= 300 && readable(t)) return t;
      }
      const parent: Element | null = el.parentElement;
      if (!parent) break;
      if (holdsOthers(parent, own)) break;
      if (parent.tagName === "FIELDSET") {
        const legend = readable(textOf(parent.querySelector("legend")));
        if (legend) return legend;
      }
      el = parent;
    }
    return "";
  };
  /** A "label" element of a custom component, inside the wrapper that holds only this field. */
  const wrapperLabel = (start: Element): string => {
    for (let box = start.parentElement, i = 0; box && box !== document.body && i < 6; box = box.parentElement, i += 1) {
      if (holdsOthers(box, [start])) break;
      for (const l of all('[data-testid*="label" i], [class*="label" i]', box)) {
        if (l === start || l.contains(start) || l.querySelector(CONTROLS)) continue;
        const t = textOf(l);
        if (t && t.length <= 300 && readable(t)) return t;
      }
    }
    return "";
  };
  let unnamed = all("[data-applyos-unnamed]").reduce((m, e) => Math.max(m, Number(attr(e, "data-applyos-unnamed")) || 0), 0);
  /** Stable across scans once tagged. */
  const placeholderName = (el: Element): string => {
    let n = Number(attr(el, "data-applyos-unnamed"));
    if (!n) {
      unnamed += 1;
      n = unnamed;
      if (arg.tag) el.setAttribute("data-applyos-unnamed", String(n));
    }
    return `Unlabelled field ${n} on this page`;
  };

  /** What the text around a file input says it takes, and whether that area is marked required. */
  const fileZone = (input: Element): { zone: "resume" | "cover"; name: string; required: boolean } | null => {
    for (let box = input.parentElement, i = 0; box && box !== document.body && box.tagName !== "FORM" && i < 6; box = box.parentElement, i += 1) {
      if (holdsOthers(box, [input])) break;
      const text = textOf(box);
      if (text.length > 600) break;
      const cover = /cover ?letter/i.test(text);
      if (!cover && !/resume|résumé|curriculum vitae|\bcv\b/i.test(text)) continue;
      const marked =
        /\*|\u2731|\(required\)/i.test(text) || box.closest('[aria-required="true"]') !== null || box.querySelector('[aria-required="true"], [required], [class*="required" i]') !== null;
      return { zone: cover ? "cover" : "resume", name: cover ? "Cover letter" : "Resume", required: marked };
    }
    return null;
  };

  const commonAncestor = (els: Element[]): Element => {
    let a: Element = els[0]?.parentElement || document.body;
    while (a !== document.body && !els.every((e) => a.contains(e))) a = a.parentElement || document.body;
    return a;
  };
  const groupQuestion = (els: HTMLElement[]): string => {
    const box = commonAncestor(els);
    const holder = box.closest('fieldset, [role="group"], [role="radiogroup"]');
    if (holder && all(NATIVE, holder).every((c) => els.includes(c))) {
      const t = readable(textOf(holder.querySelector("legend")), byIds(attr(holder, "aria-labelledby")), clean(attr(holder, "aria-label")));
      if (t) return t;
    }
    return nearbyText(box, els);
  };

  /** A label element of the group's own wrapper that belongs to none of its options. */
  const wrapperQuestion = (els: HTMLElement[]): string => {
    for (let box: Element | null = commonAncestor(els), i = 0; box && box !== document.body && i < 4; box = box.parentElement, i += 1) {
      if (all(NATIVE, box).some((c) => !els.includes(c))) break;
      for (const l of all('legend, label, [data-testid*="label" i], [class*="label" i], [class*="question" i], p', box)) {
        if (els.some((e) => l.contains(e) || labelElements(e).includes(l)) || l.querySelector(CONTROLS)) continue;
        const t = textOf(l);
        if (t && t.length <= 300 && readable(t) && !optionWord(t)) return t;
      }
    }
    return "";
  };
  /** The same-type inputs of the fieldset or ARIA group around one, when that group asks one question. */
  const holderOf = (el: HTMLElement, type: string): HTMLElement[] | null => {
    const holder = el.closest('fieldset, [role="group"], [role="radiogroup"]');
    if (!holder) return null;
    const inside = all(NATIVE, holder);
    if (inside.length < 2 || !inside.every((c) => c.tagName === "INPUT" && attr(c, "type").toLowerCase() === type)) return null;
    const asks = holder.querySelector("legend") !== null || holder.hasAttribute("aria-labelledby") || holder.getAttribute("role") === "radiogroup";
    return asks ? inside : null;
  };

  const headings = all("h1, h2, h3, h4, h5, h6, legend");
  const sectionOf = (el: Element): string => {
    const before = headings.filter((h) => h.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
    return textOf(before[before.length - 1] || null).slice(0, 200);
  };
  const inEeoSection = (el: Element): boolean => {
    const re = /voluntary self|self.?identif|equal (employment )?opportunity|\beeoc?\b|demographic/i;
    const fieldset = el.closest("fieldset");
    if (fieldset && re.test(textOf(fieldset.querySelector("legend")))) return true;
    const before = headings.filter((h) => h.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
    return re.test(textOf(before[before.length - 1] || null));
  };

  let counter = all("[data-applyos-aid]").reduce((m, e) => Math.max(m, Number(attr(e, "data-applyos-aid").slice(1)) || 0), 0);
  const aidOf = (el: Element): string => {
    let g = attr(el, "data-applyos-aid");
    if (!g && arg.tag) {
      counter += 1;
      g = "g" + counter;
      el.setAttribute("data-applyos-aid", g);
    }
    return g;
  };
  const selectorOf = (aid: string): string => `[data-applyos-aid="${aid}"]`;
  const starred = (label: string, el: Element): boolean =>
    /\*|\u2731|\(required\)/i.test(label) || labelElements(el).some((l) => /(^|[\s_-])required([\s_-]|$)/i.test(attr(l, "class")));
  const isRequired = (label: string, el: Element): boolean =>
    el.hasAttribute("required") || attr(el, "aria-required") === "true" || el.closest('[aria-required="true"]') !== null || starred(label, el);

  // ---- Workday: its widgets and its repeated "Work Experience N" panels ----
  /** A Workday field's question. Its widgets' aria-label carries the current value, so that is never used. */
  const wdLabel = (el: Element): string => {
    const box = el.closest('[data-automation-id^="formField"]');
    const own = box ? all('legend, label, [data-automation-id="formLabel"]', box).map(textOf) : [];
    return (
      readable(...own, clean(labelElements(el).map(textOf).join(" ")), labelledBy(el)) || nearbyText(el, [el as HTMLElement]) || placeholderName(el)
    );
  };
  const PANEL = /^(work ?experience|education)[ -]?(\d{1,2})(-panel)?$/i;
  const panelName = (el: Element): RegExpExecArray | null => {
    const own = PANEL.exec(attr(el, "data-automation-id"));
    if (own) return own;
    if (attr(el, "role") !== "group") return null;
    const head = el.querySelector(":scope > h3, :scope > h4, :scope > h5, :scope > div > h3, :scope > div > h4, :scope > div > h5");
    return PANEL.exec(byIds(attr(el, "aria-labelledby"))) || PANEL.exec(textOf(head));
  };
  const sectionName = (m: RegExpExecArray): "experience" | "education" => (/^work/i.test(m[1] || "") ? "experience" : "education");
  const panels: Record<"experience" | "education", number[]> = { experience: [], education: [] };
  if (wd) {
    for (const el of all('[data-automation-id], [role="group"]')) {
      const m = panelName(el);
      if (m && !panels[sectionName(m)].includes(Number(m[2]))) panels[sectionName(m)].push(Number(m[2]));
    }
  }
  const entryOf = (el: Element): { section: "experience" | "education"; index: number } | null => {
    for (let e: Element | null = el; e && e !== document.body; e = e.parentElement) {
      const m = panelName(e);
      // Workday's numbers may skip after a deletion: the position among the panels is what counts.
      if (m) return { section: sectionName(m), index: [...panels[sectionName(m)]].sort((a, b) => a - b).indexOf(Number(m[2])) + 1 };
    }
    return null;
  };

  // ---- what a field says is wrong with it, and the widgets that are not plain boxes ----
  const ERRORS = '[role="alert"], [class*="error" i], [id*="error" i], [data-automation-id="errorMessage"], [data-automation-id="inputAlert"]';
  const errorNear = (el: Element): string => {
    const ids = `${attr(el, "aria-errormessage")} ${attr(el, "aria-invalid") === "true" ? attr(el, "aria-describedby") : ""}`;
    const named = ids.split(/\s+/).filter(Boolean).map((id) => document.getElementById(id));
    for (const n of named) if (n && shown(n) && textOf(n)) return textOf(n).slice(0, 200);
    for (let box = el.parentElement, i = 0; box && box !== document.body && i < 3; box = box.parentElement, i += 1) {
      if (holdsOthers(box, [el])) break;
      const hit = all(ERRORS, box).find((e) => shown(e) && !e.querySelector("input, select, textarea") && textOf(e).length > 2);
      if (hit) return textOf(hit).slice(0, 200);
    }
    return "";
  };
  const starOf = (el: Element): string => {
    const m = /^\s*(\d{1,2})\s*(?:(?:(?:\/|out of)\s*\d{1,2}\s*)?stars?|out of\s*\d{1,2})\s*$/i.exec(attr(el, "aria-label"));
    return m ? m[1] || "" : "";
  };
  const chosenStar = (el: Element): boolean =>
    el.hasAttribute("data-applyos-set") || ["aria-pressed", "aria-checked", "aria-selected"].some((n) => attr(el, n) === "true");
  /** A box that asks for a date: it says which shape, or it opens a calendar. */
  const isDateBox = (el: Element, label: string): boolean => {
    if (wd || el.tagName !== "INPUT" || !/^(text)?$/i.test(attr(el, "type"))) return false;
    if (/\b(mm|dd|yyyy)\s*[\/.-]\s*(mm|dd|yyyy)\b/i.test(attr(el, "placeholder"))) return true;
    const opens = attr(el, "aria-haspopup") === "dialog" || /date-?picker|calendar|flatpickr/i.test(`${attr(el, "class")} ${attr(el.parentElement || el, "class")}`);
    return opens && /\bdate\b|calendar/i.test(`${label} ${attr(el, "class")} ${attr(el, "name")}`);
  };

  const fields: Record<string, unknown>[] = [];
  const done = new Set<Element>();
  const push = (el: Element, field: Record<string, unknown>) => {
    const aid = aidOf(el);
    const entry = wd ? entryOf(el) : null;
    const suffix = entry ? ` (${entry.section === "experience" ? "Work Experience" : "Education"} ${entry.index})` : "";
    const label = (clean(String(field.label || "")).slice(0, 400 - suffix.length) + suffix).trim();
    const placeholder = clean(attr(el, "placeholder")).slice(0, 200);
    const error = errorNear(el);
    fields.push({ ...field, ...(placeholder ? { placeholder } : {}), ...(error ? { error } : {}), ...(entry ? { entry } : {}), label, aid, selector: selectorOf(aid), section: sectionOf(el), ...(attr(el, "aria-invalid") === "true" ? { invalid: true } : {}), ...(inEeoSection(el) ? { eeoSection: true } : {}) });
  };

  for (const el of all(CONTROLS)) {
    if (fields.length >= arg.max) break;
    if (done.has(el)) continue;
    const tag = el.tagName;
    const type = tag === "INPUT" ? (attr(el, "type") || "text").toLowerCase() : "";
    if (["hidden", "submit", "button", "reset", "image", "password", "search"].includes(type)) continue;
    if ((el as HTMLInputElement).disabled || attr(el, "aria-disabled") === "true" || el.closest("fieldset[disabled]")) continue;
    // A password box shown as text ("show password") is still a password: its value is never read.
    if (tag === "INPUT" && /password/i.test(`${attr(el, "autocomplete")} ${attr(el, "name")} ${el.id} ${attr(el, "data-automation-id")}`)) continue;
    // Upload components often mark their own hidden file input aria-hidden.
    if ((type === "file" ? el.parentElement : el)?.closest('[aria-hidden="true"]') || inCookieBanner(el) || inChrome(el)) continue;
    if (wd) {
      // Chosen pills and an open option list belong to their widget.
      if (el.closest('[data-automation-id="selectedItemList"], [data-automation-id="selectedItem"], [data-automation-id="activeListContainer"]')) continue;
      if (/^dateSection(Month|Day|Year)-input$/.test(attr(el, "data-automation-id"))) {
        const wrapper = el.closest('[data-automation-id="dateInputWrapper"]') || el.parentElement?.parentElement || el;
        const parts = all('[data-automation-id^="dateSection"]', wrapper).filter((c) => c.tagName === "INPUT");
        parts.forEach((c) => done.add(c));
        if (!shown(wrapper)) continue;
        const last = parts[parts.length - 1] || el;
        const label = wdLabel(wrapper);
        push(last, { kind: "text", widget: "date", label, required: isRequired(label, last), filled: parts.every((c) => clean((c as HTMLInputElement).value) !== "") });
        continue;
      }
      const prompt = el.tagName === "INPUT" ? el.closest('[data-automation-id="multiSelectContainer"], [data-automation-id="multiselectInputContainer"]') : null;
      if (prompt) {
        done.add(el);
        if (!shown(prompt)) continue;
        const box = el.closest('[data-automation-id^="formField"]') || prompt;
        const label = wdLabel(el);
        push(el, { kind: "combobox", widget: "prompt", label, required: isRequired(label, el), filled: box.querySelector('[data-automation-id="selectedItem"]') !== null });
        continue;
      }
      if (el.tagName === "BUTTON" && attr(el, "aria-haspopup") === "listbox") {
        done.add(el);
        if (!shown(el) || offScreen(el) || (el as HTMLButtonElement).type === "submit" && el.closest("form") !== null) continue;
        const label = wdLabel(el);
        const value = clean(el.textContent);
        push(el, { kind: "combobox", widget: "dropdown", label, required: isRequired(label, el) || /\brequired\b/i.test(attr(el, "aria-label")), filled: value !== "" && !/^(select|choose)( one)?$/i.test(value) });
        continue;
      }
    }

    const choiceInput = type === "radio" || type === "checkbox";
    const labelShown = labelElements(el).some((l) => shown(l) && !offScreen(l));
    if (type === "file") {
      // Uploaders usually hide the real input behind a styled control: its surroundings must be on screen.
      let host = el.parentElement;
      for (let i = 0; host && i < 2 && !shown(host); i += 1) host = host.parentElement;
      if (!labelShown && !(host && host !== document.body && shown(host) && !offScreen(host))) continue;
    } else if (choiceInput) {
      if (!labelShown && !(shown(el) && !offScreen(el))) continue;
    } else {
      if (!shown(el) || offScreen(el)) continue;
      const box = el.getBoundingClientRect();
      if (!isCombo(el) && (box.width < 3 || box.height < 3 || transparent(el))) continue;
    }
    if (type !== "file" && attr(el, "tabindex") === "-1" && !directLabel(el)) continue; // honeypot
    if (!isCombo(el) && (el as HTMLInputElement).readOnly && !isDateBox(el, directLabel(el))) continue;

    if (tag === "BUTTON" && starOf(el)) {
      const holder = el.closest('[role="radiogroup"], [role="group"], fieldset') || el.parentElement;
      const stars = holder ? all("button", holder).filter((b) => starOf(b) !== "" && ((b as HTMLButtonElement).type === "button" || !(b as HTMLButtonElement).form)) : [];
      stars.forEach((b) => done.add(b));
      if (stars.length >= 3) {
        const label = groupQuestion(stars) || placeholderName(el);
        push(el, {
          kind: "radio", widget: "rating", label,
          required: isRequired(label, el) || (holder !== null && isRequired(label, holder)),
          filled: stars.some(chosenStar),
          options: stars.map(starOf),
          optionSelectors: stars.map((b) => selectorOf(aidOf(b))),
        });
        continue;
      }
    }
    if (tag === "BUTTON") {
      if (!el.hasAttribute("aria-pressed")) continue;
      const parent = el.parentElement;
      if (!parent) continue;
      const buttons = Array.from(parent.children).filter((c) => c.matches("button[aria-pressed]")) as HTMLElement[];
      buttons.forEach((b) => done.add(b));
      if (buttons.length < 2 || buttons.length > 6 || buttons.some((b) => (b as HTMLButtonElement).type !== "button")) continue;
      const label = groupQuestion(buttons);
      push(el, {
        kind: "yesno",
        label,
        required: isRequired(label, el) || isRequired(label, parent),
        filled: buttons.some((b) => attr(b, "aria-pressed") === "true"),
        options: buttons.map((b) => clean(b.textContent)),
        optionSelectors: buttons.map((b) => selectorOf(aidOf(b))),
      });
    } else if (choiceInput) {
      const name = attr(el, "name");
      const scope: ParentNode = el.closest("form") || document;
      const fieldset = el.closest("fieldset");
      let group = name
        ? all(`input[type="${type}"]`, scope).filter((r) => attr(r, "name") === name)
        : fieldset && fieldset.querySelector("legend")
          ? all(`input[type="${type}"]`, fieldset)
          : [el];
      // Differently named checkboxes under one legend are one "check all that apply" question.
      if (type === "checkbox" && group.length === 1 && fieldset && fieldset.querySelector("legend") && !fieldset.querySelector('input:not([type="checkbox"]), select, textarea')) {
        group = all('input[type="checkbox"]', fieldset);
      }
      // Options named apart (no shared name) under one question are still one question.
      if (group.length === 1) {
        const held = holderOf(el, type);
        if (held) group = held;
      }
      group.forEach((g) => done.add(g));
      const optionLabel = (r: Element): string => directLabel(r) || clean(r.nextElementSibling?.textContent) || rawLabel(r) || clean(attr(r, "value"));
      if (type === "checkbox" && group.length === 1) {
        const found = [directLabel(el), byIds(attr(el, "aria-describedby")), nearbyText(el, [el]), rawLabel(el)].find((t) => t !== "" && !optionWord(t) && !random(t));
        const label = found || groupQuestion([el]) || placeholderName(el);
        push(el, { kind: "checkbox", label, required: isRequired(label, el), filled: (el as HTMLInputElement).checked });
      } else {
        const found = [groupQuestion(group), readable(byIds(attr(el, "aria-describedby"))), wrapperQuestion(group)].find((t) => t !== "" && !optionWord(t));
        const label = found || placeholderName(el);
        push(el, {
          kind: type === "radio" ? "radio" : "checkboxes",
          label,
          required: group.some((r) => isRequired(label, r)),
          filled: group.some((r) => (r as HTMLInputElement).checked),
          // "4 stars" reads as 4, so a saved number finds it.
          options: group.every((r) => starOf(r) !== "") ? group.map(starOf) : group.map(optionLabel),
          optionSelectors: group.map((r) => selectorOf(aidOf(r))),
          ...(type === "checkbox" ? { multi: true } : {}),
        });
      }
    } else {
      done.add(el);
      const role = attr(el, "role");
      // A listbox or menu that belongs to another control is not a field of its own.
      if (role === "listbox" && el.id && document.querySelector(`[aria-controls="${CSS.escape(el.id)}"], [aria-owns="${CSS.escape(el.id)}"]`)) continue;
      // A wrapper around real inputs is listed through them.
      if (/^(radiogroup|checkbox|listbox)$/.test(role) && tag !== "INPUT" && tag !== "SELECT" && el.querySelector('input:not([type=hidden]), button[aria-pressed]')) continue;
      if (role === "checkbox" && tag === "INPUT") continue;
      // A description is only the question when the field's own label is a machine id.
      const described = machine(clean(labelElements(el).map(textOf).join(" ")) || clean(attr(el, "aria-label"))) ? readable(byIds(attr(el, "aria-describedby"))) : "";
      const zone = type === "file" ? fileZone(el) : null;
      const resolved =
        directLabel(el) || described || (role === "radiogroup" ? readable(textOf(el.querySelector("legend"))) : "") || nearbyText(el, [el]) ||
        wrapperLabel(el) || readable(clean(attr(el, "placeholder")), clean(attr(el, "title"))) || rawLabel(el);
      // Never the name or id attribute, and never an option's own word.
      const found = optionWord(resolved) ? groupQuestion([el]) : resolved;
      // An uploader's own wording ("Upload file") gives way to what its area is for.
      const named = zone && !/resume|résumé|curriculum|\bcv\b|cover ?letter/i.test(found) ? zone.name : found;
      const label = named || placeholderName(el);
      const required = isRequired(label, el) || (zone?.zone === "resume" && zone.required);
      const value = clean((el as HTMLInputElement).value);
      const limit = Number(attr(el, "maxlength"));
      const base = { label, required, ...(Number.isInteger(limit) && limit > 0 ? { maxLength: limit } : {}) };
      if (isCombo(el)) {
        let single = false;
        for (let up = el.parentElement, i = 0; up && i < 6; up = up.parentElement, i += 1) {
          if (all(NATIVE, up).filter((c) => c !== el && shown(c) && !c.closest('[aria-hidden="true"]')).length > 0) break;
          if (all('[class*="single-value"], [class*="singleValue"], [class*="multi-value"], [class*="multiValue"]', up).some(shown)) single = true;
        }
        const multi = el.closest('[class*="is-multi"], [class*="--is-multi"]') !== null || attr(el, "aria-multiselectable") === "true";
        push(el, { ...base, kind: "combobox", filled: value !== "" || single, ...(multi ? { multi: true } : {}) });
      } else if (tag === "SELECT") {
        const select = el as HTMLSelectElement;
        const placeholder = (o: HTMLOptionElement) => o.value === "" || /^(select\b|choose\b|please\b|--|\u2014)/i.test(clean(o.textContent));
        const chosen = select.options[select.selectedIndex];
        push(el, {
          ...base,
          kind: select.multiple ? "unknown" : "select",
          filled: chosen !== undefined && !placeholder(chosen),
          options: Array.from(select.options).filter((o) => !placeholder(o) && !o.disabled).map((o) => clean(o.textContent)).slice(0, 1000),
        });
      } else if (type === "file") {
        // Workday clears its input after an upload and lists the file beside it.
        const workdayUpload = wd && attr(el, "data-automation-id") === "file-upload-input-ref";
        const area = el.closest('[role="group"], [data-automation-id*="resume" i], [data-automation-id^="formField"]') || el.parentElement?.parentElement || el;
        const listed = workdayUpload && area.querySelector('[data-automation-id="file-upload-successful"], [data-automation-id="file-upload-item"]') !== null;
        push(el, {
          ...base,
          ...(workdayUpload && /resume|\bcv\b/i.test(sectionOf(el)) ? { label: sectionOf(el), required } : {}),
          kind: "file",
          ...(zone ? { zone: zone.zone } : {}),
          filled: ((el as HTMLInputElement).files?.length || 0) > 0 || listed,
          accept: attr(el, "accept").slice(0, 300),
          hint: clean(`${attr(el, "name")} ${el.id}`).slice(0, 200),
        });
      } else if (type === "range") {
        const input = el as HTMLInputElement;
        const min = Number(attr(el, "min") || 0);
        const step = Number(attr(el, "step") || 1);
        const count = Math.floor((Number(attr(el, "max") || 100) - min) / step) + 1;
        // A short scale is a choice: its steps are the options.
        const options = count >= 2 && count <= 21 ? Array.from({ length: count }, (_, i) => String(Number((min + i * step).toFixed(4)))) : null;
        push(el, {
          ...base, widget: "range", kind: options ? "select" : "text",
          // It always holds something: only a moved or deliberately set one is answered.
          filled: input.value !== input.defaultValue || el.hasAttribute("data-applyos-set"),
          ...(options ? { options } : {}),
        });
      } else if (type === "date" || isDateBox(el, label)) {
        push(el, { ...base, kind: "text", widget: "datepicker", filled: value !== "" });
      } else if (tag === "TEXTAREA" || el.isContentEditable) {
        push(el, { ...base, kind: "textarea", filled: tag === "TEXTAREA" ? value !== "" : clean(el.textContent) !== "" });
      } else if (tag === "INPUT") {
        const kind = type === "email" || type === "tel" || type === "url" ? type : type === "text" || type === "number" ? "text" : "unknown";
        push(el, { ...base, kind, filled: value !== "" });
      } else {
        // Custom widgets (div comboboxes, ARIA radios and checkboxes) are never driven: the human's.
        push(el, { ...base, kind: "unknown", filled: el.querySelector('[aria-checked="true"], [aria-selected="true"]') !== null || attr(el, "aria-checked") === "true" });
      }
    }
  }

  // ---- the page's own controls (what may be clicked is decided outside the page, by clicks.ts) ----
  const controlText = (el: Element): string =>
    clean(el.tagName === "INPUT" ? (el as HTMLInputElement).value : (el as HTMLElement).innerText || attr(el, "aria-label") || attr(el, "title")).slice(0, 200);
  const controls: Record<string, unknown>[] = [];
  const clickables = all('a, button, [role="button"], [role="tab"], input[type="button"], input[type="submit"]')
    .filter((el) => !done.has(el) && !el.hasAttribute("aria-pressed") && shown(el) && !offScreen(el));
  // Workday's Back / Save and Continue / Submit bar is a footer, but it is the application's own.
  const wdFooter = (el: Element): boolean => wd && /^(pageFooter|bottom-navigation)/.test(attr(el, "data-automation-id"));
  const regionOf = (el: Element): string => (inCookieBanner(el) ? "cookie" : inChrome(el) && !wdFooter(el) ? "chrome" : "main");
  // Page content first, so a long menu never crowds it out.
  const ordered = [...clickables.filter((el) => regionOf(el) !== "chrome"), ...clickables.filter((el) => regionOf(el) === "chrome")];
  for (const el of ordered) {
    if (controls.length >= arg.maxControls) break;
    const text = controlText(el);
    if (!text) continue;
    const form = (el as HTMLButtonElement).form || el.closest("form");
    const anchor = el.tagName === "A" ? (el as HTMLAnchorElement) : null;
    const leaves = anchor !== null && /^https?:/i.test(anchor.href) && !(attr(el, "href") || "#").startsWith("#");
    const aid = aidOf(el);
    controls.push({
      aid,
      selector: selectorOf(aid),
      role: attr(el, "role") === "tab" ? "tab" : anchor ? "link" : "button",
      text,
      type: form && (el as HTMLButtonElement).type === "submit" ? "submit" : "button",
      href: anchor && leaves ? anchor.href.slice(0, 4000) : null,
      region: regionOf(el),
      // Workday's "Add" sits in its section's group; the nearest heading would be a date's legend inside the last entry.
      section: (wd ? byIds(el.closest('[role="group"][aria-labelledby]')?.getAttribute("aria-labelledby") || "").slice(0, 200) : "") || sectionOf(el),
      inForm: form !== null && all(NATIVE, form).some(shown),
      disabled: (el as HTMLButtonElement).disabled === true || attr(el, "aria-disabled") === "true",
    });
  }

  const WD_ERRORS = wd ? ', [data-automation-id="errorMessage"], [data-automation-id="inputAlert"]' : "";
  const errors = all('[role="alert"], [class*="error" i], [id*="error" i]' + WD_ERRORS)
    .filter((el) => shown(el) && !offScreen(el) && !inCookieBanner(el) && !el.querySelector("input, select, textarea, button"))
    .map((el) => clean(el.textContent))
    .filter((t) => t.length > 2 && t.length <= 200);
  const reviewPage = headings
    .filter(shown)
    .some((h) => /review (and submit|your (application|information|answers|details))|application review|^review( application)?$/i.test(textOf(h)));

  const captchaSelector = 'iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"], iframe[src*="challenges.cloudflare"], .g-recaptcha, .h-captcha, .cf-turnstile, [data-applyos-captcha]';
  // Known job-system iframes count even while tiny or not yet sized (Stripe's Greenhouse embed starts collapsed and
  // resizes after load); other iframes only when they are a real visible panel.
  const ATS_FRAME_RE = /(greenhouse\.io\/embed\/job_app|jobs\.lever\.co|jobs\.ashbyhq\.com|myworkdayjobs\.com|icims\.com|smartrecruiters\.com|workable\.com)/i;
  // A lazy frame keeps its address in data-src; an inline one (srcdoc) has none and is listed as "srcdoc".
  const frameSrc = (f: Element): string => {
    const own = attr(f, "src");
    if (own && own !== "about:blank") return (f as HTMLIFrameElement).src;
    if (f.hasAttribute("srcdoc")) return "srcdoc";
    const lazy = f.getAttribute("data-src");
    return lazy && URL.canParse(lazy, document.baseURI) ? new URL(lazy, document.baseURI).href : "";
  };
  const iframes = all("iframe")
    .filter((f) => {
      const src = frameSrc(f);
      // An inline frame is only ever reported, never opened, so its size does not matter.
      if (src === "srcdoc" || ATS_FRAME_RE.test(src)) return !inCookieBanner(f);
      return shown(f) && !inCookieBanner(f) && f.getBoundingClientRect().height > 100;
    })
    .map(frameSrc)
    .filter((s) => s === "srcdoc" || (/^https?:/i.test(s) && !/recaptcha|hcaptcha|turnstile|challenges\.cloudflare/i.test(s)))
    .map((s) => s.slice(0, 4000));

  const stepName = (): string => {
    const texts = [...all('[data-automation-id="progressBarActiveStep"]'), ...all("h2").filter(shown)].map((e) => textOf(e).toLowerCase());
    const known: Array<[string, RegExp]> = [
      ["my_information", /my information/], ["my_experience", /my experience/], ["application_questions", /application questions/],
      ["voluntary_disclosures", /voluntary disclosures/], ["self_identify", /self.?identif/], ["review", /\breview\b/],
    ];
    for (const t of texts) {
      const hit = known.find(([, re]) => re.test(t));
      if (hit) return hit[0];
    }
    return "other";
  };

  return {
    ...(wd
      ? {
          step: stepName(),
          entries: { experience: panels.experience.length, education: panels.education.length },
          busy: all('[data-automation-id="loadingSpinner"], [data-automation-id="wd-LoadingPanel"]').some(shown),
          emailSignIn: all('button, a, [role="button"]').some(
            (el) =>
              shown(el) && !offScreen(el) && !inChrome(el) &&
              (/^SignInWithEmail(Button)?$/i.test(attr(el, "data-automation-id")) || /^sign in with email$/i.test(clean(attr(el, "aria-label") || el.textContent))),
          ),
        }
      : {}),
    fields,
    controls,
    errors: Array.from(new Set(errors)).slice(0, 10),
    cookieBanner: all('[id*="cookie" i], [class*="cookie" i], #onetrust-banner-sdk').some(shown),
    reviewPage,
    iframes: iframes.slice(0, 30),
    // A sign-in box in the site header is not a wall.
    password: all('input[type="password"]').some((p) => shown(p) && !offScreen(p) && !inChrome(p)),
    captcha: document.querySelector(captchaSelector) !== null,
  };
}

/** Records what a click would have opened in a new tab (the automation drives one tab only). Self-contained. */
export function captureWindowOpen(): void {
  const w = window as Window & { __applyosOpened?: string };
  w.__applyosOpened = "";
  window.open = (url?: string | URL) => {
    w.__applyosOpened = url ? new URL(String(url), location.href).href : "";
    return null;
  };
}

export function readWindowOpen(): string {
  return (window as Window & { __applyosOpened?: string }).__applyosOpened || "";
}
