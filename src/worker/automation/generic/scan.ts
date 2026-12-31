import { MAPPING_LABEL_MAX } from "@/domain/label-cap";
import { heldSchema, settleFilled } from "@/domain/empty-value";
import { z } from "zod";
import type { DomWindow } from "./dom";

/**
 * The page snapshot: ONE in-page evaluate reads the fields, the buttons / links / tabs, validation errors, iframes,
 * password and CAPTCHA markers. It changes nothing but `data-applyos-*` marker attributes. It reads the rendered tree, open
 * shadow roots included, so `installDom` (dom.ts) must have run on the page first. The result is page content, so it is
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
  label: z.string().max(MAPPING_LABEL_MAX),
  required: z.boolean(),
  filled: z.boolean(),
  /** Required only by a mark beside the question, not by the control itself. */
  starOnly: z.boolean().optional(),
  options: z.array(z.string().max(400)).max(10000).optional(),
  optionSelectors: z.array(z.string().max(100)).max(500).optional(),
  multi: z.boolean().optional(),
  maxLength: z.number().int().positive().optional(),
  eeoSection: z.boolean().optional(),
  /** The signature or date box of the disability form, by its name. */
  signs: z.enum(["name", "date"]).optional(),
  /** File inputs: what the text around the input says it is for. */
  zone: z.enum(["resume", "cover"]).optional(),
  /** File inputs: the accept attribute, and name + id. */
  accept: z.string().max(300).optional(),
  hint: z.string().max(200).optional(),
  /** dropdown / prompt / date: Workday's, for workday/actor.ts. datepicker / range / rating: generic/widgets.ts. */
  /** choice: a yes/no or radio pair built from buttons or ARIA radios. menu: a pick-only custom select. autocomplete: typed, then picked from suggestions. */
  /** A box with no label of its own, joined to the one before by "to" and the like (refine.ts names the pair). */
  joined: z.boolean().optional(),
  widget: z.enum(["dropdown", "prompt", "date", "datepicker", "range", "rating", "choice", "menu", "autocomplete"]).optional(),
  /** The box's placeholder, and the validation message beside it. Page text: never log. */
  placeholder: z.string().max(200).optional(),
  /** Added after the scan (field-help.ts). */
  help: z.string().max(2000).optional(),
  error: z.string().max(200).optional(),
  /** Text the control shows as its current or empty value: refine.ts takes it out of the label. */
  current: z.array(z.string().max(200)).max(6).optional(),
  /** Under a work or education heading (which one, in page order): refine.ts turns this into `entry`. */
  panel: z.object({ section: z.enum(["experience", "education"]), heading: z.number().int(), number: z.number().int().positive().optional(), at: z.number().int().nonnegative().optional() }).optional(),
  /** The "Work Experience N" / "Education N" panel the field is in (N counted from 1): the employer's or school's, not the candidate's. */
  entry: z.object({ section: z.enum(["experience", "education"]), index: z.number().int().positive() }).optional(),
  /** What the box shows, judged by domain/empty-value.ts and then dropped. Never log. */
  held: heldSchema.optional(),
}).transform(settleFilled);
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
  /** Set when the control sits in a pop-up that covers the page: what that pop-up holds (clicks.ts decides). */
  overlay: z.object({ name: z.string().max(400), text: z.string().max(4000), blocked: z.boolean(), choices: z.array(z.string().max(400)).max(40) }).optional(),
  /** An item of an opened menu (an "Apply" button's dropdown). */
  menu: z.boolean().optional(),
  /** Part of a web component. */
  inShadow: z.boolean().optional(),
});
export type PageControl = z.infer<typeof controlSchema>;

export const pageScanSchema = z.object({
  fields: z.array(fieldSchema).max(MAX_FIELDS),
  controls: z.array(controlSchema).max(MAX_CONTROLS),
  /** Visible validation messages. Page text, may quote what was typed: never log. */
  errors: z.array(z.string().max(200)).max(10),
  cookieBanner: z.boolean(),
  /** The document title and the first headings on screen: what says "this is a sign-in" (domain/sign-in-page.ts). */
  title: z.string().max(200).optional(),
  headings: z.array(z.string().max(200)).max(12).optional(),
  /** A heading says this is the page to check before sending. */
  reviewPage: z.boolean(),
  iframes: z.array(z.string().max(4000)).max(30),
  password: z.boolean(),
  captcha: z.boolean(),
  /** A CAPTCHA the person can see and has to deal with (not an invisible one or its badge). */
  challenge: z.boolean().optional(),
  /** A dialog over the page (domain/ready-check.ts). Page text: never log. */
  dialog: z.object({ heading: z.string().max(200), text: z.string().max(4000), buttons: z.array(z.string().max(400)).max(40), filled: z.boolean(), boxes: z.number().int().optional(), covers: z.number().int().optional(), uploads: z.number().int().optional(), others: z.number().int().optional(), upload: z.string().max(100).optional(), inside: z.array(z.string().max(20)).max(40).optional() }).optional(),
  /** Workday only: which page of the application, how many entry panels it shows, and whether it is still loading. */
  step: z.enum(["my_information", "my_experience", "application_questions", "voluntary_disclosures", "self_identify", "review", "other"]).optional(),
  entries: z.object({ experience: z.number().int(), education: z.number().int() }).optional(),
  /** Entry panels found on a site that is not Workday (refine.ts). */
  panels: z.object({ experience: z.number().int(), education: z.number().int() }).optional(),
  busy: z.boolean().optional(),
  /** Countries the page's own JobPosting data gives for the job. */
  jobCountries: z.array(z.string().max(80)).max(10).optional(),
  /** How many open shadow roots the page holds. */
  shadowHosts: z.number().int().optional(),
  /** The password boxes ask for a new password, not a sign-in. */
  newPassword: z.boolean().optional(),
  /** Workday only: a sign-in wall that shows social buttons and "Sign in with email" before any password box. */
  emailSignIn: z.boolean().optional(),
});
export type PageScan = z.infer<typeof pageScanSchema>;

/** Self-contained: it runs inside the page. */
export function scanPage(arg: { tag: boolean; max: number; maxControls: number; workday?: boolean }): unknown {
  const wd = arg.workday === true;
  const CONTROLS = 'input, select, textarea, [contenteditable=""], [contenteditable="true"], [role="combobox"], [role="listbox"], [role="radiogroup"], [role="checkbox"], button[aria-pressed], button[aria-label*="star" i], button[aria-label*="out of" i]' + (wd ? ', button[aria-haspopup="listbox"]' : "");
  const NATIVE = "input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=reset]):not([type=image]), select, textarea";
  const dom = (window as DomWindow).__applyosDom!;
  // The whole rendered tree once; smaller searches walk their own subtree.
  const FLAT = dom.all("*");
  const order = new Map<Element, number>(FLAT.map((e, i): [Element, number] => [e, i]));
  const all = (sel: string, root: Element | Document = document): HTMLElement[] => (root === document ? FLAT.filter((e) => e.matches(sel)) : dom.all(sel, root));
  const up = (el: Element): Element | null => dom.up(el);
  const closest = (el: Element, sel: string): Element | null => dom.closest(el, sel);
  const clean = (s: string | null | undefined): string => (s || "").replace(/\s+/g, " ").trim();
  const attr = (el: Element, n: string): string => el.getAttribute(n) || "";

  /** Text of a node without the text of controls, menus and scripts inside it. */
  const textOf = (node: Node | null, skip?: (e: Element) => boolean): string => {
    if (!node) return "";
    const parts: string[] = [];
    const walk = (n: Node, depth: number) => {
      if (n.nodeType === 3) parts.push(n.textContent || "");
      if (n.nodeType !== 1 || depth > 12) return;
      const e = n as Element;
      if (depth > 0 && skip?.(e)) return;
      if (/^(SELECT|INPUT|TEXTAREA|BUTTON|SCRIPT|STYLE|NOSCRIPT|SVG)$/i.test(e.tagName) || e.getAttribute("role") === "listbox") return;
      // A live status line ("3 results available") is not part of the question: it changes as the box is typed into.
      if (depth > 0 && (e.getAttribute("role") === "status" || (e.hasAttribute("aria-live") && !e.querySelector("input, select, textarea, label")))) return;
      for (const c of dom.nodes(e)) walk(c, depth + 1);
    };
    walk(node, 0);
    return clean(parts.join(" "));
  };
  /** A field's own validation message, which a label around or beside it must not take in. */
  const errorOf = (field: Element) => {
    const invalid = attr(field, "aria-invalid") === "true";
    const named = new Set(`${attr(field, "aria-errormessage")} ${invalid ? attr(field, "aria-describedby") : ""}`.split(/\s+/).filter(Boolean));
    return (n: Element): boolean =>
      (attr(n, "role") === "alert" || (n.id !== "" && named.has(n.id)) || (invalid && n.hasAttribute("aria-live")) ||
        /(^|[\s_-])(error|invalid|validation)([\s_-]|$)|(error|validation)[_-]?(message|msg|text)/i.test(`${n.id} ${attr(n, "class")}`)) &&
      !n.querySelector("input, select, textarea, label");
  };
  /** A label's words without that message (all of them when nothing else would be left). */
  const labelText = (field: Element, node: Node): string => textOf(node, errorOf(field)) || textOf(node);
  const byIds = (ids: string, from: Element): string => clean(ids.split(/\s+/).filter(Boolean).map((id) => textContent(dom.byId(from, id))).join(" "));
  const textContent = (el: Element | null): string => (el ? (el.shadowRoot || dom.first("slot", el) ? textOf(el) : clean(el.textContent)) : "");
  /** An aria-labelledby chain: parts that are only a role or a menu's placeholder are dropped, references are followed. */
  const labelledBy = (el: Element, depth = 0): string =>
    clean(
      attr(el, "aria-labelledby").split(/\s+/).filter(Boolean).map((id) => {
        const ref = dom.byId(el, id);
        if (!ref || ref === el || dom.contains(el, ref)) return "";
        const own = (dom.all("*", ref).some(errorOf(el)) ? labelText(el, ref) : textContent(ref)) || clean(attr(ref, "aria-label"));
        const t = own || (depth < 2 ? labelledBy(ref, depth + 1) : "");
        return generic(t) ? "" : t;
      }).join(" "),
    );

  const shown = (el: Element): boolean => {
    for (let e: Element | null = el; e; e = up(e)) {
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
    for (let e: Element | null = el; e; e = up(e)) if (window.getComputedStyle(e).opacity === "0") return true;
    return false;
  };
  const inCookieBanner = (el: Element): boolean => {
    for (let e: Element | null = el; e && e !== document.body && e !== document.documentElement; e = up(e)) {
      if (/cookie|onetrust|cc-window|cc-banner|cky-|truste|cookiebot/i.test(`${e.id} ${attr(e, "class")} ${attr(e, "aria-label")}`)) return true;
      if (/dialog/.test(attr(e, "role")) && /\bcookies?\b/i.test(e.textContent || "") && !dom.first("input[type=file], textarea", e)) return true;
    }
    return false;
  };
  const inChrome = (el: Element): boolean => closest(el, 'nav, header, footer, [role="search"], [role="navigation"]') !== null;
  /** A wrapper that says it owns a list, around this one input. */
  const ownsList = (el: Element): boolean => {
    const box = closest(el, '[aria-haspopup="listbox"][aria-owns], [aria-haspopup="listbox"][aria-controls]');
    return box !== null && box !== el && dom.all("input:not([type=hidden]), select, textarea", box).length === 1;
  };
  const isCombo = (el: Element): boolean =>
    el.tagName === "INPUT" && (attr(el, "role") === "combobox" || /^(list|both)$/.test(attr(el, "aria-autocomplete")) || attr(el, "aria-haspopup") === "listbox" || ownsList(el));
  /** A pick-only dropdown drawn without an input: the element itself is the combobox and names its list. */
  const isBoxCombo = (el: Element): boolean =>
    !/^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(el.tagName) && attr(el, "role") === "combobox" &&
    ["aria-owns", "aria-controls", "aria-haspopup"].some((n) => attr(el, n) !== "") && !dom.first("input:not([type=hidden]), select, textarea", el);

  const labelElements = (el: Element): Element[] => Array.from((el as HTMLInputElement).labels || []);
  /** An input's name or id shown as text ("multiQuestionAnswer2002462") says nothing about the question. */
  const machine = (t: string): boolean => !/\s/.test(t) && /[A-Za-z]/.test(t) && (/\d{4,}/.test(t) || /^[a-z]+(?:[A-Z][a-z]*)+[_-]?\d+$/.test(t) || random(t));
  /** A generated id ("SyQErh5BOd"): one long token mixing both cases with digits, or with no vowel at all. */
  const random = (t: string): boolean => {
    const bare = t.replace(/[\s*\u2731:]+$/, "");
    if (!/^[A-Za-z0-9_-]{8,}$/.test(bare)) return false;
    return (/[a-z]/.test(bare) && /[A-Z]/.test(bare) && /\d/.test(bare)) || (/[A-Za-z]/.test(bare) && !/[aeiouy]/i.test(bare));
  };
  /** Set while one field's label is looked for, when a lone connector word stood where the question would. */
  let sawConnector = false;
  /** A role, a tag, a menu's placeholder or an uploader's status says nothing about the question either. */
  const generic = (t: string): boolean => {
    // "*" alone is a required mark, not a label.
    if (!/[\p{L}\p{N}]/u.test(t)) return true;
    const n = t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    return (
      /^(text ?box|text|input|field|button|combo ?box|list ?box|drop ?down|(please )?(select|choose)( one| an option| a value| from the list)?( required)?|required|search( here)?|start typing( to search)?|type (here|to search)|enter (text|value))$/.test(n) ||
      /^(total )?\d+ files? selected$|^no file (chosen|selected)$|^drag( and)? drop\b/.test(n)
    );
  };
  const readable = (...texts: string[]): string => texts.find((t) => t !== "" && !machine(t) && !generic(t)) || "";
  const directLabel = (el: Element): string =>
    readable(clean(labelElements(el).map((l) => labelText(el, l)).join(" ")), clean(attr(el, "aria-label")), labelledBy(el)) || componentLabel(el);
  /** A web component keeps its label on the host element or slots it in. Only a host that holds this field alone. */
  const componentLabel = (el: Element): string => {
    for (let h = dom.host(el), i = 0; h && i < 4; h = dom.host(h), i += 1) {
      if (holdsOthers(h, [el])) break;
      const slotted = Array.from(h.children).filter((c) => c.tagName === "LABEL" || attr(c, "slot") === "label");
      const found = readable(
        clean(slotted.map((l) => textOf(l)).join(" ")), clean(labelElements(h).map((l) => textOf(l)).join(" ")),
        clean(attr(h, "label")), clean(attr(h, "data-label")), clean(attr(h, "aria-label")), labelledBy(h),
      );
      if (found) return found;
    }
    return "";
  };
  /** The attribute on a component that holds only this field. */
  const hostHas = (el: Element, test: (h: Element) => boolean): boolean => {
    for (let h = dom.host(el), i = 0; h && i < 4; h = dom.host(h), i += 1) {
      if (holdsOthers(h, [el])) break;
      if (test(h)) return true;
    }
    return false;
  };
  /** The machine id a field was labelled with: the last resort. Never a generated one. */
  const rawLabel = (el: Element): string => {
    const t = clean(labelElements(el).map((l) => labelText(el, l)).join(" ")) || clean(attr(el, "aria-label"));
    return generic(t) || random(t) ? "" : t;
  };
  /** An option's own words name a choice, never the question. */
  const optionWord = (t: string): boolean => /^(yes|no|true|false|n\/?a)[\s*\u2731]*$/i.test(t);
  const OTHER_FIELDS = `${NATIVE}, [role="combobox"], [role="textbox"], [contenteditable="true"]`;
  const holdsOthers = (box: Element, own: Element[]): boolean =>
    // A dropdown's hidden native twin (kept for small screens) is not another field.
    dom.some(box, (c) => c.matches(OTHER_FIELDS) && !(c.tagName === "SELECT" && window.getComputedStyle(c).display === "none") && !own.some((o) => o === c || dom.contains(o, c) || dom.contains(c, o)));

  /** A drawn dropdown's outermost box: its question stands beside that, never inside (where the chosen value is). */
  const comboShell = (el: Element): Element => {
    let shell = el;
    for (let box = up(el), i = 0; box && box !== document.body && i < 5; box = up(box), i += 1) {
      if (holdsOthers(box, [el]) || !/select|combo|control|value|input-?container/i.test(attr(box, "class"))) break;
      shell = box;
    }
    return shell;
  };

  /** A wrapper that holds nothing beside the element: no text and no control. It is not a level of the page. */
  const bare = (parent: Element, el: Element): boolean =>
    dom.children(parent).every((c) => c === el || attr(c, "aria-hidden") === "true" || (!c.matches(CONTROLS) && !dom.first(CONTROLS, c) && textOf(c) === ""));
  /** Legend, heading or text just before the element; never climbs into a container that holds other fields. */
  const nearbyText = (start: Element, own: Element[]): string => {
    let el: Element | null = start;
    for (let depth = 0, climbed = 0; el && el !== document.body && depth < 4 && climbed < 12; ) {
      const parent: Element | null = up(el);
      const siblings: Element[] = parent ? dom.children(parent) : [];
      for (let i = siblings.indexOf(el) - 1; i >= 0; i -= 1) {
        const s = siblings[i]!;
        if (s.matches(CONTROLS) || dom.first(CONTROLS, s)) break;
        // Far up, a page heading is not this field's question.
        if (climbed >= 4 && s.matches("h1, h2, h3")) break;
        const t = textOf(s);
        // A lone "to" between two boxes asks nothing: this box belongs to the one before it.
        if (/^\s*(to|and|or|through|thru|-|\u2013|\u2014|&|~)\s*[*:]?\s*$/i.test(t)) {
          sawConnector = true;
          return "";
        }
        if (t && t.length <= 300 && readable(t)) return t;
      }
      if (!parent) break;
      if (holdsOthers(parent, own)) break;
      if (parent.tagName === "FIELDSET") {
        const legend = readable(textOf(dom.first("legend", parent)));
        if (legend) return legend;
      }
      // Stepping out of a shadow root or through a slot is not another level of the page.
      if (parent === el.parentElement) {
        climbed += 1;
        if (!bare(parent, el)) depth += 1;
      }
      el = parent;
    }
    return "";
  };
  /** A "label" element of a custom component, inside the wrapper that holds only this field. */
  const wrapperLabel = (start: Element): string => {
    for (let box = up(start), i = 0; box && box !== document.body && i < 6; box = up(box), i += 1) {
      if (holdsOthers(box, [start])) break;
      for (const l of all('[data-testid*="label" i], [class*="label" i]', box)) {
        if (l === start || dom.contains(l, start) || dom.first(CONTROLS, l)) continue;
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
    for (let box = up(input), i = 0; box && box !== document.body && box.tagName !== "FORM" && i < 10; box = up(box), i += 1) {
      if (holdsOthers(box, [input])) break;
      const text = textOf(box);
      if (text.length > 600) break;
      const cover = /cover ?letter/i.test(text);
      if (!cover && !/resume|résumé|curriculum vitae|\bcv\b/i.test(text)) continue;
      const marked =
        /\*|\u2731|\(required\)/i.test(text) || closest(box, '[aria-required="true"]') !== null || dom.first('[aria-required="true"], [required], [class*="required" i]', box) !== null;
      return { zone: cover ? "cover" : "resume", name: cover ? "Cover letter" : "Resume", required: marked };
    }
    return null;
  };

  const commonAncestor = (els: Element[]): Element => {
    let a: Element = (els[0] && up(els[0])) || document.body;
    while (a !== document.body && !els.every((e) => dom.contains(a, e))) a = up(a) || document.body;
    return a;
  };
  const groupQuestion = (els: HTMLElement[]): string => {
    const box = commonAncestor(els);
    const holder = closest(box, 'fieldset, [role="group"], [role="radiogroup"]');
    if (holder && all(NATIVE, holder).every((c) => els.includes(c))) {
      const t = readable(textOf(dom.first("legend", holder)), byIds(attr(holder, "aria-labelledby"), holder), clean(attr(holder, "aria-label")));
      if (t) return t;
    }
    return nearbyText(box, els) || readable(clean(attr(box, "label"))) || (dom.host(box) ? readable(clean(attr(dom.host(box)!, "label"))) : "");
  };

  /** A label element of the group's own wrapper that belongs to none of its options. */
  const wrapperQuestion = (els: HTMLElement[]): string => {
    for (let box: Element | null = commonAncestor(els), i = 0; box && box !== document.body && i < 4; box = up(box), i += 1) {
      if (all(NATIVE, box).some((c) => !els.includes(c))) break;
      for (const l of all('legend, label, [data-testid*="label" i], [class*="label" i], [class*="question" i], p', box)) {
        if (els.some((e) => dom.contains(l, e) || labelElements(e).includes(l)) || dom.first(CONTROLS, l)) continue;
        const t = textOf(l);
        if (t && t.length <= 300 && readable(t) && !optionWord(t)) return t;
      }
    }
    return "";
  };
  /** The same-type inputs of the fieldset or ARIA group around one, when that group asks one question. */
  const holderOf = (el: HTMLElement, type: string): HTMLElement[] | null => {
    const holder = closest(el, 'fieldset, [role="group"], [role="radiogroup"]');
    if (!holder) return null;
    const inside = all(NATIVE, holder);
    if (inside.length < 2 || !inside.every((c) => c.tagName === "INPUT" && attr(c, "type").toLowerCase() === type)) return null;
    const asks = dom.first("legend", holder) !== null || holder.hasAttribute("aria-labelledby") || holder.getAttribute("role") === "radiogroup";
    return asks ? inside : null;
  };

  /** The work or education heading a field sits under, with no heading of the same or a higher rank in between. */
  const ENTRY_HEADING =
    /^((work|professional|employment|job) (experience|history)|work history|(experience|employment|education)( history| information| details)?|(previous|past|prior) (employers?|employment)|employer|school)\s*(#?\s*\d{1,2})?\s*\*?$/i;
  // Many sites draw their headings as plain boxes with a heading class.
  const headings = all('h1, h2, h3, h4, h5, h6, legend, [role="heading"], div[class*="heading" i], div[class*="title" i]').filter((h) => {
    if (h.tagName !== "DIV" || attr(h, "role") === "heading") return true;
    const text = textOf(h);
    if (!text || text.length > 80 || dom.first('input, select, textarea, button, [role="combobox"]', h)) return false;
    return /heading/i.test(attr(h, "class")) || ENTRY_HEADING.test(text);
  });
  const headingsBefore = (el: Element): HTMLElement[] => {
    const at = order.get(el) ?? FLAT.length;
    return headings.filter((h) => (order.get(h) ?? FLAT.length) < at && !dom.contains(h, el));
  };
  const sectionOf = (el: Element): string => {
    const before = headingsBefore(el);
    return textOf(before[before.length - 1] || null).slice(0, 200);
  };
  const inEeoSection = (el: Element): boolean => {
    const re = /voluntary self|self.?identif|equal (employment )?opportunity|\beeoc?\b|demographic/i;
    const fieldset = closest(el, "fieldset");
    if (fieldset && re.test(textOf(dom.first("legend", fieldset)))) return true;
    const before = headingsBefore(el);
    return re.test(textOf(before[before.length - 1] || null));
  };
  const rank = (h: Element): number => (/^H[1-6]$/.test(h.tagName) ? Number(h.tagName[1]) : Number(attr(h, "aria-level")) || (h.tagName === "LEGEND" ? 7 : 3));
  /** "workHistory.companyName.0", "work-history-address-0-country", "education[0].school". */
  const INDEXED = /(?:(work[-_]?history|work[-_]?experience|employment[-_]?history|education[-_]?history)(?:[.\[\]_-]+[a-z]+)*?|(education|employment|experience))(?:[.\[_-]+)(\d{1,2})(?!\d)/i;
  const REMOVER = /^(delete|remove)( this)? (work history|work experience|employment( history)?|experience|education( history)?|school)$/i;
  const removers = all('button, a, [role="button"]').filter((b) => REMOVER.test(clean(b.textContent)));
  const sectionOfWord = (word: string): "experience" | "education" => (/education|school/i.test(word) ? "education" : "experience");
  type Panel = { section: "experience" | "education"; heading: number; number?: number; at?: number };
  const indexedPanel = (el: Element): Panel | null => {
    for (const n of ["id", "name", "data-for", "aria-owns", "aria-controls"]) {
      const m = INDEXED.exec(attr(el, n));
      // "education[0]" and "education.0" are entries; "education-level-2" is not.
      if (m && (m[1] || /(education|employment|experience)(\[|\.)\d/i.test(m[0]))) return { section: sectionOfWord(m[1] || m[2] || ""), heading: -1, at: Number(m[3]) };
    }
    return null;
  };
  /** The box that holds this field and exactly one "Delete this ..." button, and no heading about anything else. */
  const removablePanel = (el: Element): Panel | null => {
    for (let box = up(el), i = 0; box && i < 8 && !/^(BODY|MAIN|FORM)$/.test(box.tagName); box = up(box), i += 1) {
      const inside = removers.filter((b) => dom.contains(box!, b));
      if (inside.length === 0) continue;
      if (inside.length > 1 || headings.some((h) => dom.contains(box!, h) && !ENTRY_HEADING.test(textOf(h)))) return null;
      const section = sectionOfWord(clean(inside[0]!.textContent));
      return { section, heading: -1, at: removers.filter((b) => sectionOfWord(clean(b.textContent)) === section).indexOf(inside[0]!) };
    }
    return null;
  };
  const panelOf = (el: Element): Panel | null => {
    const known = indexedPanel(el) || removablePanel(el);
    if (known) return known;
    const before = headingsBefore(el);
    let highest = 99;
    for (let i = before.length - 1; i >= 0; i -= 1) {
      const h = before[i]!;
      const text = textOf(h);
      const hit = ENTRY_HEADING.exec(text);
      if (hit && highest > rank(h)) {
        const n = /(\d{1,2})\s*\*?$/.exec(text);
        return { section: sectionOfWord(text), heading: order.get(h) ?? 0, ...(n && Number(n[1]) > 0 ? { number: Number(n[1]) } : {}) };
      }
      highest = Math.min(highest, rank(h));
    }
    return null;
  };

  // Numbers are never used twice in a document, and an element drawn anew under the same id gets its old one back.
  const memo = window as unknown as { __applyosAids?: { last: number; byId: Map<string, string> } };
  const aids = (memo.__applyosAids ??= { last: 0, byId: new Map<string, string>() });
  const taken = new Set(all("[data-applyos-aid]").map((e) => attr(e, "data-applyos-aid")));
  for (const g of taken) aids.last = Math.max(aids.last, Number(g.slice(1)) || 0);
  const aidOf = (el: Element): string => {
    let g = attr(el, "data-applyos-aid");
    if (!g && arg.tag) {
      const identity = el.id ? `${el.tagName}#${el.id}` : "";
      const old = identity ? aids.byId.get(identity) : undefined;
      g = old && !taken.has(old) ? old : "g" + (aids.last += 1);
      el.setAttribute("data-applyos-aid", g);
      taken.add(g);
      if (identity) aids.byId.set(identity, g);
    }
    return g;
  };
  const selectorOf = (aid: string): string => `[data-applyos-aid="${aid}"]`;
  const punctuation = (t: string): boolean => t !== "" && !/[\p{L}\p{N}]/u.test(t);
  const starred = (label: string, el: Element): boolean =>
    /\*|\u2731|\(required\)/i.test(label) ||
    labelElements(el).some((l) => /(^|[\s_-])required([\s_-]|$)/i.test(attr(l, "class")) || (punctuation(textOf(l)) && /[*\u2731]/.test(textOf(l))));
  /** The text following a box whose own label is only a mark, never past another field. */
  const textAfter = (el: Element): string => {
    for (let node: Element | null = el, i = 0; node && node !== document.body && i < 3; node = up(node), i += 1) {
      const parts: string[] = [];
      for (let s = node.nextElementSibling; s; s = s.nextElementSibling) {
        if (s.matches(CONTROLS) || dom.first(CONTROLS, s)) break;
        if (!errorOf(el)(s)) parts.push(textOf(s, errorOf(el)));
      }
      const t = clean(parts.join(" ")).replace(/^[*\u2731\s]+/, "");
      if (readable(t)) return t.slice(0, 2000);
      const parent = up(node);
      if (!parent || holdsOthers(parent, [el])) break;
    }
    return "";
  };
  /** A star drawn beside the question's words (a sibling, or CSS), not part of the label the box points at. */
  const starBeside = (label: string, el: Element): boolean => {
    const name = clean(label).toLowerCase();
    if (name.length < 3) return false;
    for (let box = up(el), i = 0; box && box !== document.body && i < 4; box = up(box), i += 1) {
      const text = clean(textOf(box)).toLowerCase();
      const at = text.indexOf(name);
      if (at >= 0 && /^\s?[*\u2731]/.test(text.slice(at + name.length))) return true;
      if (at >= 0) return dom.all("label, [class*=label i]", box).some((l) => clean(textOf(l)).toLowerCase() === name && /[*\u2731]/.test(window.getComputedStyle(l, "::after").content));
    }
    return false;
  };
  const isRequired = (label: string, el: Element): boolean =>
    el.hasAttribute("required") || attr(el, "aria-required") === "true" || closest(el, '[aria-required="true"]') !== null || starred(label, el) || starBeside(label, el) ||
    hostHas(el, (h) => (h.hasAttribute("required") && attr(h, "required") !== "false") || /\*/.test(attr(h, "label")));

  // ---- Workday: its widgets and its repeated "Work Experience N" panels ----
  /** A Workday field's question. Its widgets' aria-label carries the current value, so that is never used. */
  const wdLabel = (el: Element): string => {
    const box = el.closest('[data-automation-id^="formField"]');
    const own = box ? all('legend, label, [data-automation-id="formLabel"]', box).map((n) => textOf(n)) : [];
    return (
      readable(...own, clean(labelElements(el).map((n) => textOf(n)).join(" ")), labelledBy(el)) || nearbyText(el, [el as HTMLElement]) || placeholderName(el)
    );
  };
  const PANEL = /^(work ?experience|education)[ -]?(\d{1,2})(-panel)?$/i;
  const panelName = (el: Element): RegExpExecArray | null => {
    const own = PANEL.exec(attr(el, "data-automation-id"));
    if (own) return own;
    if (attr(el, "role") !== "group") return null;
    const head = el.querySelector(":scope > h3, :scope > h4, :scope > h5, :scope > div > h3, :scope > div > h4, :scope > div > h5");
    return PANEL.exec(byIds(attr(el, "aria-labelledby"), el)) || PANEL.exec(textOf(head));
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
    const named = ids.split(/\s+/).filter(Boolean).map((id) => dom.byId(el, id));
    for (const n of named) if (n && shown(n) && textOf(n)) return textOf(n).slice(0, 200);
    for (let box = up(el), i = 0; box && box !== document.body && i < 3; box = up(box), i += 1) {
      if (holdsOthers(box, [el])) break;
      const hit = all(ERRORS, box).find((e) => shown(e) && !dom.first("input, select, textarea", e) && textOf(e).length > 2);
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
    if (opens && /\bdate\b|calendar/i.test(`${label} ${attr(el, "class")} ${attr(el, "name")}`)) return true;
    // A masked "Available to start" box that shows no format.
    const masked = /^[_\s/.-]{6,}$/.test(attr(el, "placeholder")) || (attr(el, "inputmode") === "numeric" && /date/i.test(`${attr(el, "class")} ${attr(el, "name")} ${el.id} ${attr(el, "data-testid")}`));
    return masked && /\b(date|available to start|availability|start)\b/i.test(label) && !/\b(phone|zip|postal)\b/i.test(label);
  };

  const textOf0 = (o: Element | undefined): string => clean(o?.textContent);
  const UPLOAD_METHOD = /^(from (your )?(device|computer)|from my (device|computer)|upload( from (your |my )?(device|computer)| a| your| my)?( resume| cv| file)?|choose( a)? file|attach( a| your)? (resume|cv))$/i;
  const offersUpload = FLAT.some(
    (e) => e.matches('a, button, [role="button"], label') && UPLOAD_METHOD.test(clean(e.textContent)) && shown(e) && !offScreen(e),
  );
  // "Use my resume" beside "Type it in myself": the page's one unnamed file input is that resume.
  const resumeChoice =
    all('input[type="file"]').length === 1 &&
    FLAT.some((e) => e.matches('button, [role="button"], label') && /^use my (resume|cv)$/i.test(clean(e.textContent)) && shown(e) && !offScreen(e));
  const choiceResume = (el: Element): boolean => resumeChoice && !/cover/i.test(`${attr(el, "name")} ${el.id}`);
  /** A resume-first page: the file input stays hidden behind "From Device" and the like. */
  const hiddenResume = (el: Element): boolean =>
    choiceResume(el) ||
    offersUpload && /resume|r\u00e9sum\u00e9|curriculum|(^|[^a-z])cv([^a-z]|$)/i.test(`${attr(el, "name")} ${el.id} ${attr(el, "aria-label")}`) && !/cover/i.test(`${attr(el, "name")} ${el.id}`);

  const fields: Record<string, unknown>[] = [];
  const done = new Set<Element>();
  /** What a box shows, for the worker to tell a real value from a prompt or a mask. */
  const heldOf = (el: Element, shownValue?: string): Record<string, unknown> => {
    const box = el as HTMLInputElement;
    const placeholders = ["placeholder", "data-placeholder", "aria-placeholder"].map((n) => attr(el, n).slice(0, 200)).filter(Boolean);
    const value = shownValue ?? (typeof box.value === "string" ? box.value : el.textContent || "");
    return { value: value.slice(0, 400), placeholders, ...(typeof box.defaultValue === "string" ? { untouched: box.value === box.defaultValue } : {}) };
  };
  // The disability form's signature and date boxes, named so by the site (JazzHR).
  const signs = (el: Element, kind: string): { signs?: "name" | "date" } => {
    if (kind !== "text" && kind !== "date") return {};
    const m = /disabilit\w*[_-](signature|date)/i.exec(`${attr(el, "name")} ${el.id}`);
    return m ? { signs: /date/i.test(`${attr(el, "name")} ${el.id}`) ? "date" : "name" } : {};
  };
  const push = (el: Element, field: Record<string, unknown>) => {
    const aid = aidOf(el);
    const entry = wd ? entryOf(el) : null;
    const suffix = entry ? ` (${entry.section === "experience" ? "Work Experience" : "Education"} ${entry.index})` : "";
    const label = (clean(String(field.label || "")).slice(0, 2000 - suffix.length) + suffix) /* MAPPING_LABEL_MAX */.trim();
    const placeholder = clean(attr(el, "placeholder")).slice(0, 200);
    const error = errorNear(el);
    const panel = entry || wd ? null : panelOf(el);
    const value = (el as HTMLInputElement).value;
    const singles = up(el) ? all('[class*="single-value"], [class*="singleValue"], [class*="selected-value"]', up(el)!).map((n) => textOf(n)) : [];
    const chosen = el.tagName === "SELECT" ? textOf0((el as HTMLSelectElement).options[(el as HTMLSelectElement).selectedIndex]) : "";
    const first = el.tagName === "SELECT" ? textOf0((el as HTMLSelectElement).options[0]) : "";
    const current = [chosen, first, placeholder, ...singles, typeof value === "string" && el.tagName === "INPUT" && !/^(radio|checkbox|file)$/.test(attr(el, "type")) ? value : "", el.tagName === "INPUT" || el.tagName === "SELECT" || el.tagName === "TEXTAREA" ? "" : clean(el.textContent)]
      .map((t) => clean(t).slice(0, 200)).filter(Boolean).slice(0, 6);
    const kind = String(field.kind);
    const starOnly = field.required === true && !el.hasAttribute("required") && attr(el, "aria-required") !== "true";
    // A matching tool's upload that is too many wrappers away from its own words for `matchTool` to see them.
    if (kind === "file" && noContactBoxes && MATCH_TOOL.test(label)) return;
    // One very long option (a consent written as an answer) must not fail the whole page's schema.
    const options = Array.isArray(field.options) ? { options: field.options.slice(0, 10000).map((o) => String(o).slice(0, 400)) } : {};
    fields.push({ ...field, ...options, ...(starOnly ? { starOnly: true } : {}), ...(panel ? { panel } : {}), ...((kind === "select" || kind === "combobox" || kind === "unknown") && current.length > 0 ? { current } : {}), ...(placeholder ? { placeholder } : {}), ...(error ? { error } : {}), ...(entry ? { entry } : {}), label, aid, selector: selectorOf(aid), section: sectionOf(el), ...(attr(el, "aria-invalid") === "true" ? { invalid: true } : {}), ...(inEeoSection(el) ? { eeoSection: true } : {}), ...signs(el, kind) });
  };

  // ---- things on a page that are never the application: chat assistants, job alerts, searches ----
  const CHAT_MARK = /(^|[\s_-])(oda[-_]?chat|chat[-_]?(bot|widget|window|box|panel|container|footer|wrapper|root|launcher|frame|dialog|app|ui|input)|web[-_]?chat|intercom[-_](container|app|lightweight|frame|messenger)|drift[-_](widget|frame|chat|conductor)|zendesk[-_](chat|widget)|zopim|ze[-_]?widget|(olivia|paradox)[-_](chat|widget|app)|(virtual|digital)[-_]?assistant)([\s_-]|$)|(^|\s)(chat|assistant)(\s|$)/i;
  const CHAT_NAME = /\b(chat(bot)?|virtual assistant|digital assistant|job assistant)\b/i;
  const CHAT_ASK = /^(ask me( anything| something| a question)?|ask( us)? a question|type (a|your) message|message the (bot|assistant))[\s.\u2026!?]*$/i;
  const fieldCount = (box: Element): number => dom.all("input:not([type=hidden]):not([type=submit]):not([type=button]), select, textarea", box).length;
  const chatted = (el: Element): boolean => {
    if (CHAT_ASK.test(clean(attr(el, "placeholder"))) || CHAT_ASK.test(clean(attr(el, "aria-label")))) return true;
    for (let box: Element | null = el; box && box !== document.body && box !== document.documentElement; box = up(box)) {
      const marked = CHAT_MARK.test(`${box.id} ${attr(box, "class")}`) || (box !== el && CHAT_NAME.test(`${attr(box, "aria-label")} ${attr(box, "title")}`));
      // A box holding a whole form's worth of fields is a page, whatever it is called.
      if (marked && fieldCount(box) <= 4) return true;
    }
    return false;
  };
  const SIDE_MARK = /(^|[\s_-])(job[-_]?alerts?|alerts?[-_]?(form|signup|subscribe|subscription)|e?mail[-_]?subscri\w*|subscribe|subscription|newsletter|talent[-_]?(community|network)|search[-_]?form|(job|keyword)[-_]?search)([\s_-]|$)/i;
  const SIDE_BUTTON = /^(create (a |my )?(job )?alert|(sign up for|get|set up) (job )?alerts?|subscribe|join( our| the)? talent (community|network|pool)|notify me|search (for )?(all )?jobs|find (a )?jobs?)$/i;
  const SIDE_LABEL = /\breceive (an? |job )?alerts?\b|^search (by )?(keywords?|location)\b|^search (for )?(jobs|openings)\b/i;
  const BUTTONS = 'button, input[type="submit"], input[type="button"], a[role="button"]';
  const wordsOf = (b: Element): string => clean(b.tagName === "INPUT" ? (b as HTMLInputElement).value : b.textContent || attr(b, "aria-label"));
  /** A job-alert, talent-community, newsletter or search box: nothing in it is the application. */
  const aside = (el: Element): boolean => {
    const own = [attr(el, "placeholder"), attr(el, "aria-label"), ...Array.from((el as HTMLInputElement).labels || [], (l) => textOf(l))];
    if (own.some((t) => SIDE_LABEL.test(clean(t)))) return true;
    for (let box = up(el), i = 0; box && box !== document.body && i < 6; box = up(box), i += 1) {
      if (dom.first('input[type="file"]', box) !== null || fieldCount(box) > 6) return false;
      if (box.tagName === "FORM" && SIDE_MARK.test(`${box.id} ${attr(box, "class")} ${attr(box, "name")}`)) return true;
      const buttons = dom.all(BUTTONS, box).map(wordsOf);
      if (buttons.some((t) => SIDE_BUTTON.test(t)) && !buttons.some((t) => /\bapply\b|submit (my )?application/i.test(t))) return true;
      // Never past the field's own form: what is beside it is not about it.
      if (box.tagName === "FORM") return false;
    }
    return false;
  };
  const notOurs = (el: Element): boolean => chatted(el) || aside(el);

  // With one clear application form on the page, job-alert and search widgets beside it are not part of it.
  const applications = all("form").filter((f) => dom.first('input[type="file"], input[type="email"]', f) !== null && dom.all("input:not([type=hidden]), select, textarea", f).length >= 3);
  const applicationForm = applications.length === 1 ? applications[0]! : null;
  const WIDGET = /(^|[\s_-])(job[-_]?)?(search|alerts?|subscribe|newsletter|filters?)([\s_-]|$)/i;
  const elsewhere = (el: Element): boolean => {
    if (!applicationForm || dom.contains(applicationForm, el)) return false;
    if (closest(el, "form")) return true;
    for (let box: Element | null = el; box && box !== document.body; box = up(box)) if (WIDGET.test(`${attr(box, "class")} ${box.id}`)) return true;
    return false;
  };

  // "See how well you match": a posting's own matching tool, not the application. Only where no contact box exists.
  const MATCH_TOOL = /how (well )?you(r (resume|skills|experience))? match|\b(ai|resume|job) match(ing)?\b|match score|jobs that match|see if you('re| are) a (match|good fit)/i;
  const noContactBoxes = all('input[type="email"], input[type="tel"], textarea').length === 0;
  const matchTool = (el: Element): boolean => {
    if (!noContactBoxes) return false;
    let box = up(el);
    for (let i = 0; box && box !== document.body && i < 5; i += 1, box = up(box)) {
      if (dom.all("input:not([type=hidden]):not([type=file]), select, textarea", box).length > 0) return false;
      if (MATCH_TOOL.test(clean(box.textContent).slice(0, 600))) return true;
    }
    return false;
  };

  // Buttons too: a yes/no pair or a pick-only select is one. Every other button is skipped below.
  for (const el of all(`${CONTROLS}, [role="radio"], button`)) {
    if (fields.length >= arg.max) break;
    if (done.has(el)) continue;
    const tag = el.tagName;
    const type = tag === "INPUT" ? (attr(el, "type") || "text").toLowerCase() : "";
    if (["hidden", "submit", "button", "reset", "image", "password", "search"].includes(type)) continue;
    if ((el as HTMLInputElement).disabled || attr(el, "aria-disabled") === "true" || closest(el, "fieldset[disabled]")) continue;
    // A password box shown as text ("show password") is still a password: its value is never read.
    if (tag === "INPUT" && /password/i.test(`${attr(el, "autocomplete")} ${attr(el, "name")} ${el.id} ${attr(el, "data-automation-id")}`)) continue;
    // The upload of a dialog that has been closed is not on the page any more.
    if (type === "file") {
      const modal = closest(el, '[role="dialog"], [role="alertdialog"], dialog, [aria-modal="true"], [class*="modal" i]');
      let closed = false;
      for (let e = modal; e && !closed; e = up(e)) closed = window.getComputedStyle(e).display === "none" || window.getComputedStyle(e).visibility === "hidden" || e.hasAttribute("hidden");
      if (closed) continue;
    }
    // Upload components often mark their own hidden file input aria-hidden.
    if (type === "file" && matchTool(el)) continue;
    const concealed = type === "file" && hiddenResume(el);
    const outer = type === "file" ? up(el) : el;
    if ((outer && !concealed && closest(outer, '[aria-hidden="true"]')) || inCookieBanner(el) || inChrome(el) || elsewhere(el) || notOurs(el)) continue;
    // The search box of a phone's country list is not a question.
    if (tag === "INPUT" && /^search\b.{0,12}\b(country|countries|region|dial|code)/i.test(`${attr(el, "aria-label") || attr(el, "placeholder")}`)) continue;
    if (wd) {
      // Chosen pills and an open option list belong to their widget.
      if (el.closest('[data-automation-id="selectedItemList"], [data-automation-id="selectedItem"], [data-automation-id="activeListContainer"]')) continue;
      if (/^dateSection(Month|Day|Year)-input$/.test(attr(el, "data-automation-id"))) {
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
        const parts = all('[data-automation-id^="dateSection"]', wrapper).filter((c) => c.tagName === "INPUT");
        parts.forEach((c) => done.add(c));
        if (!shown(wrapper)) continue;
        const last = parts[parts.length - 1] || el;
        const label = wdLabel(wrapper);
        // Workday may keep nothing in the input and only announce or draw the number.
        const held = (c: HTMLElement): boolean => {
          const shownPart = wrapper.querySelector(`[data-automation-id="${attr(c, "data-automation-id").replace(/-input$/, "-display")}"]`);
          return clean((c as HTMLInputElement).value) !== "" || /\d/.test(`${attr(c, "aria-valuenow")} ${shownPart?.textContent || ""}`);
        };
        push(last, { kind: "text", widget: "date", label, required: isRequired(label, last), filled: parts.every(held) });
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
        push(el, { kind: "combobox", widget: "dropdown", label, required: isRequired(label, el) || /\brequired\b/i.test(attr(el, "aria-label")), filled: value !== "" && !/^(select|choose)( one)?$/i.test(value), held: heldOf(el, value) });
        continue;
      }
    }

    const choiceInput = type === "radio" || type === "checkbox";
    const labelShown = labelElements(el).some((l) => shown(l) && !offScreen(l));
    if (type === "file") {
      // Uploaders usually hide the real input behind a styled control: its surroundings must be on screen.
      let box = up(el);
      for (let i = 0; box && i < 2 && !shown(box); i += 1) box = up(box);
      if (!concealed && !labelShown && !(box && box !== document.body && shown(box) && !offScreen(box))) continue;
    } else if (choiceInput) {
      if (!labelShown && !(shown(el) && !offScreen(el))) continue;
    } else {
      if (!shown(el) || offScreen(el)) continue;
      const box = el.getBoundingClientRect();
      if (!isCombo(el) && (box.width < 3 || box.height < 3 || transparent(el))) {
        // A native select drawn over by a styled box with no control of its own: its visible label vouches for it.
        const drawn = tag === "SELECT" && attr(el, "tabindex") !== "-1" &&
          labelElements(el).some((l) => shown(l) && !offScreen(l) && !transparent(l)) &&
          dom.all('input:not([type=hidden]), select, [role="combobox"], [aria-haspopup]', up(el) ?? el).every((c) => c === el);
        if (!drawn) continue;
      }
    }
    if (type !== "file" && attr(el, "tabindex") === "-1" && !directLabel(el)) continue; // honeypot
    // A tag box only takes a tag on Enter, which is never pressed: blank when optional, the user's when not.
    const tags = tag === "INPUT" && (closest(el, ".react-tagsinput") !== null || /press enter/i.test(attr(el, "placeholder")));
    if (tags && !isRequired(directLabel(el) || nearbyText(el, [el]), el)) continue;
    if (!isCombo(el) && (el as HTMLInputElement).readOnly && !isDateBox(el, directLabel(el))) continue;

    const role0 = attr(el, "role");
    // Plain Yes / No buttons: only ones that cannot submit a form (type="button", or outside every form).
    const plainYesNo =
      tag === "BUTTON" && !el.hasAttribute("aria-pressed") && /^(yes|no)$/i.test(clean(el.textContent)) &&
      (attr(el, "type").toLowerCase() === "button" || ((el as HTMLButtonElement).form === null && !el.hasAttribute("type")));
    if ((role0 === "radio" && tag !== "INPUT" && !starOf(el)) || plainYesNo) {
      const holder = closest(el, '[role="radiogroup"]') || up(el);
      const group = holder
        ? plainYesNo
          ? dom.children(holder).filter((c): c is HTMLElement => c.tagName === "BUTTON" && /^(yes|no)$/i.test(clean(c.textContent)))
          : all('[role="radio"]', holder)
        : [];
      group.forEach((c) => done.add(c));
      // Native radios inside are read as what they are.
      const native = group.some((c) => dom.first('input[type="radio"]', c) !== null);
      const texts = group.map((c) => textOf0(c) || textOf(c) || clean(attr(c, "aria-label")));
      if (!native && group.length >= 2 && group.length <= 8 && (!plainYesNo || group.length === 2) && texts.every(Boolean)) {
        const label = groupQuestion(group) || placeholderName(el);
        push(el, {
          kind: "yesno", widget: "choice", label,
          required: isRequired(label, el) || (holder !== null && isRequired(label, holder)),
          filled: group.some((c) => ["aria-checked", "aria-pressed", "aria-selected", "data-selected"].some((n) => attr(c, n) === "true") || /(^|[\s_-])(selected|active|checked)([\s_-]|$)/i.test(attr(c, "class"))),
          options: texts,
          optionSelectors: group.map((c) => selectorOf(aidOf(c))),
        });
      }
      continue;
    }

    if (tag === "BUTTON" && starOf(el)) {
      const holder = closest(el, '[role="radiogroup"], [role="group"], fieldset') || up(el);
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
    const opener = tag === "BUTTON" && attr(el, "aria-haspopup") === "listbox" && dom.host(el) !== null;
    if (tag === "BUTTON" && !opener) {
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
      const scope: Element | Document = closest(el, "form") || document;
      const fieldset = closest(el, "fieldset");
      let group = name
        ? all(`input[type="${type}"]`, scope).filter((r) => attr(r, "name") === name)
        : fieldset && dom.first("legend", fieldset)
          ? all(`input[type="${type}"]`, fieldset)
          : [el];
      // Differently named checkboxes under one legend are one "check all that apply" question.
      if (type === "checkbox" && group.length === 1 && fieldset && dom.first("legend", fieldset) && !dom.first('input:not([type="checkbox"]), select, textarea', fieldset)) {
        group = all('input[type="checkbox"]', fieldset);
      }
      // Options named apart (no shared name) under one question are still one question.
      if (group.length === 1) {
        const held = holderOf(el, type);
        if (held) group = held;
      }
      group.forEach((g) => done.add(g));
      const optionLabel = (r: Element): string =>
        directLabel(r) || clean(r.nextElementSibling?.textContent) || clean(labelElements(r).map((n) => textOf(n)).join(" ")) || rawLabel(r) || clean(attr(r, "value"));
      if (type === "checkbox" && group.length === 1) {
        const marked = punctuation(clean(labelElements(el).map((n) => textOf(n)).join(" ")) || clean(attr(el, "aria-label")));
        const described = clean(attr(el, "aria-describedby").split(/\s+/).filter(Boolean).map((id) => dom.byId(el, id)).map((n) => (n && !errorOf(el)(n) ? textContent(n) : "")).join(" "));
        const found = [directLabel(el), readable(described), marked ? textAfter(el) : "", nearbyText(el, [el]), rawLabel(el)].find((t) => t !== "" && !optionWord(t) && !random(t));
        const label = found || groupQuestion([el]) || placeholderName(el);
        push(el, { kind: "checkbox", label, required: isRequired(label, el), filled: (el as HTMLInputElement).checked });
      } else {
        const found = [groupQuestion(group), readable(byIds(attr(el, "aria-describedby"), el)), wrapperQuestion(group)].find((t) => t !== "" && !optionWord(t));
        const label = found || placeholderName(el);
        const on = type === "radio" ? (group.find((r) => (r as HTMLInputElement).checked) as HTMLInputElement | undefined) : undefined;
        push(el, {
          kind: type === "radio" ? "radio" : "checkboxes",
          label,
          required: group.some((r) => isRequired(label, r)),
          filled: group.some((r) => (r as HTMLInputElement).checked),
          // "No answer", chosen by the site itself, is no answer (domain/empty-value.ts).
          ...(on ? { held: { value: (optionLabel(on) || "chosen").slice(0, 400), option: { first: group[0] === on, initial: on.defaultChecked } } } : {}),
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
      if (role === "listbox" && el.id && all(`[aria-controls="${CSS.escape(el.id)}"], [aria-owns="${CSS.escape(el.id)}"]`).length > 0) continue;
      // A wrapper around real inputs is listed through them.
      if (/^(radiogroup|checkbox|listbox|combobox)$/.test(role) && tag !== "INPUT" && tag !== "SELECT" && dom.first('input:not([type=hidden]), button[aria-pressed]', el)) continue;
      // ARIA radios under a radiogroup are read one group at a time, above.
      if (role === "radiogroup" && tag !== "INPUT" && dom.first('[role="radio"], button', el)) continue;
      if (role === "checkbox" && tag === "INPUT") continue;
      // A description is only the question when the field's own label is a machine id.
      const described = machine(clean(labelElements(el).map((n) => textOf(n)).join(" ")) || clean(attr(el, "aria-label"))) ? readable(byIds(attr(el, "aria-describedby"), el)) : "";
      const zone = type === "file" ? (choiceResume(el) ? { zone: "resume" as const, name: "Resume", required: true } : fileZone(el)) : null;
      sawConnector = false;
      const resolved =
        directLabel(el) || described || (role === "radiogroup" ? readable(textOf(dom.first("legend", el))) : "") || (isCombo(el) && comboShell(el) !== el ? nearbyText(comboShell(el), [el]) : "") || nearbyText(el, [el]) ||
        wrapperLabel(el) || readable(clean(attr(el, "placeholder")), clean(attr(el, "title"))) || rawLabel(el);
      // Never the name or id attribute, and never an option's own word.
      const found = optionWord(resolved) ? groupQuestion([el]) : resolved;
      // An uploader's own wording ("Upload file") gives way to what its area is for.
      const named = zone && !/resume|résumé|curriculum|\bcv\b|cover ?letter/i.test(found) ? zone.name : found;
      const resumeNamed = type === "file" && !named && /resume/i.test(`${attr(el, "name")} ${el.id}`);
      const label = (type === "file" && choiceResume(el)) || (concealed && (!named || /^(choose|select|browse|from )/i.test(named))) ? "Resume" : named || (resumeNamed ? "Resume" : placeholderName(el));
      const required = isRequired(label, el) || (zone?.zone === "resume" && zone.required) || concealed;
      const value = clean((el as HTMLInputElement).value);
      const limit = Number(attr(el, "maxlength"));
      const base = { label, required, ...(sawConnector && !named ? { joined: true } : {}), ...(Number.isInteger(limit) && limit > 0 ? { maxLength: limit } : {}) };
      // Inside an autocomplete component a plain box is one too.
      let suggests = false;
      let menu = false;
      for (let h = dom.host(el), i = 0; h && i < 3; h = dom.host(h), i += 1) {
        if (holdsOthers(h, [el])) break;
        if (/autocomplete|typeahead|autosuggest/i.test(h.tagName)) suggests = true;
        if (/-select$/i.test(h.tagName)) menu = true;
      }
      const boxed = isBoxCombo(el);
      if (tags) {
        push(el, { ...base, kind: "unknown", filled: false });
      } else if (boxed) {
        const shownText = clean(textOf(dom.first(".rw-input", el) || el));
        push(el, { ...base, widget: "menu", kind: "combobox", filled: shownText !== "" && !/^(-+|\u2014+|(please )?(select|choose)\b.*)$/i.test(shownText), held: heldOf(el, shownText) });
      } else if (isCombo(el) || opener || (suggests && tag === "INPUT" && /^(text)?$/i.test(type))) {
        let single = false;
        for (let box = up(el), i = 0; box && i < 6; box = up(box), i += 1) {
          if (all(NATIVE, box).filter((c) => c !== el && shown(c) && !closest(c, '[aria-hidden="true"]')).length > 0) break;
          if (all('[class*="single-value"], [class*="singleValue"], [class*="multi-value"], [class*="multiValue"]', box).some(shown)) single = true;
        }
        const multi = closest(el, '[class*="is-multi"], [class*="--is-multi"]') !== null || attr(el, "aria-multiselectable") === "true";
        const pickOnly = opener || (tag === "INPUT" && (el as HTMLInputElement).readOnly && (menu || dom.host(el) !== null));
        const widget = pickOnly ? "menu" : suggests || dom.host(el) !== null ? "autocomplete" : undefined;
        const held = opener ? !generic(clean(el.textContent)) && clean(el.textContent) !== "" : value !== "";
        push(el, { ...base, ...(widget ? { widget } : {}), kind: "combobox", filled: held || single, ...(multi ? { multi: true } : {}), ...(held && !single ? { held: heldOf(el, opener ? clean(el.textContent) : value) } : {}) });
      } else if (tag === "SELECT") {
        const select = el as HTMLSelectElement;
        const placeholder = (o: HTMLOptionElement) => o.value === "" || /^(select\b|choose\b|please\b|--|\u2014)/i.test(clean(o.textContent));
        const chosen = select.options[select.selectedIndex];
        push(el, {
          ...base,
          kind: select.multiple ? "unknown" : "select",
          filled: chosen !== undefined && !placeholder(chosen),
          ...(chosen ? { held: { value: clean(chosen.textContent).slice(0, 400), option: { emptyValue: chosen.value === "", disabled: chosen.disabled, first: select.selectedIndex === 0, initial: chosen.defaultSelected } } } : {}),
          options: Array.from(select.options).filter((o) => !placeholder(o) && !o.disabled).map((o) => clean(o.textContent)).slice(0, 10000),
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
        push(el, { ...base, kind: "text", widget: "datepicker", filled: value !== "", held: heldOf(el) });
      } else if (tag === "TEXTAREA" || el.isContentEditable) {
        push(el, { ...base, kind: "textarea", filled: tag === "TEXTAREA" ? value !== "" : clean(el.textContent) !== "", held: heldOf(el, tag === "TEXTAREA" ? value : clean(el.textContent)) });
      } else if (tag === "INPUT") {
        const kind = type === "email" || type === "tel" || type === "url" ? type : type === "text" || type === "number" ? "text" : "unknown";
        // A box holding only the dial code the widget put there ("+1") is empty.
        const phoneBox = type === "tel" || /\b(phone|telephone)\b|\bmobile (number|no)\b|^mobile\b\s*\*?$/i.test(label);
        const stub = phoneBox && !/extension|how many|years/i.test(label) && /^[+\d\s().-]+$/.test(value) && value.replace(/\D/g, "").length < 7;
        push(el, { ...base, kind, filled: value !== "" && !stub, held: heldOf(el) });
      } else {
        // Custom widgets (div comboboxes, ARIA radios and checkboxes) are never driven: the human's.
        push(el, { ...base, kind: "unknown", filled: el.querySelector('[aria-checked="true"], [aria-selected="true"]') !== null || attr(el, "aria-checked") === "true" });
      }
    }
  }

  // ---- the page's own controls (what may be clicked is decided outside the page, by clicks.ts) ----
  // A button in a component takes its words through a slot, which innerText does not follow.
  const composed = (el: Element): boolean => dom.host(el) !== null || el.shadowRoot !== null || dom.first("slot", el) !== null;
  /** A slot has no box of its own, so only an outright hidden element is left out. */
  const unrendered = (el: Element): boolean => window.getComputedStyle(el).display === "none" || window.getComputedStyle(el).visibility === "hidden";
  const buttonText = (el: Element): string =>
    clean(dom.nodes(el).map((n) => (n.nodeType === 3 ? n.textContent || "" : n.nodeType === 1 && !/^(STYLE|SCRIPT|SVG)$/i.test((n as Element).tagName) && !unrendered(n as Element) ? buttonText(n as Element) || "" : "")).join(" "));
  const controlText = (el: Element): string =>
    clean(
      el.tagName === "INPUT"
        ? (el as HTMLInputElement).value
        : (composed(el) ? buttonText(el) : (el as HTMLElement).innerText) || attr(el, "aria-label") || attr(el, "title") || (dom.host(el) ? attr(dom.host(el)!, "label") || attr(dom.host(el)!, "aria-label") : ""),
    ).slice(0, 200);
  /** What a component says its button is. */
  const hostType = (el: Element): string => {
    const h = dom.host(el);
    return h ? attr(h, "type").toLowerCase() : "";
  };
  /** The highest dialog or overlay around a control, when it lies over the whole viewport. */
  const POPUP = /modal|overlay|popup|pop-up|lightbox|backdrop|interstitial/i;
  const coveringBox = (el: Element): Element | null => {
    let box: Element | null = null;
    let fixed = false;
    for (let e: Element | null = el; e && e !== document.body && e !== document.documentElement; e = up(e)) {
      if (window.getComputedStyle(e).position === "fixed") fixed = true;
      if (/^(dialog|alertdialog)$/.test(attr(e, "role")) || e.tagName === "DIALOG" || attr(e, "aria-modal") === "true" || POPUP.test(`${e.id} ${attr(e, "class")}`)) box = fixed ? e : box;
    }
    if (!box) return null;
    return coversViewport(box) ? box : null;
  };
  const at = (x: number, y: number): Element | null => {
    let hit = document.elementFromPoint(x, y);
    while (hit?.shadowRoot) {
      const inner: Element | null = hit.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    return hit;
  };
  const coversViewport = (box: Element): boolean => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const centre = at(w / 2, h / 2);
    // The corners may be a backdrop drawn beside the dialog rather than around it.
    const covers = centre !== null && dom.contains(box, centre) && [[0.03, 0.03], [0.97, 0.03], [0.03, 0.97], [0.97, 0.97]].every(([x = 0, y = 0]) => {
      const hit = at(w * x, h * y);
      return hit !== null && (dom.contains(box!, hit) || (/backdrop|overlay|scrim|mask/i.test(`${hit.id} ${attr(hit, "class")}`) && window.getComputedStyle(hit).position === "fixed"));
    });
    return covers;
  };
  /** What a click at the middle of a field would land on instead of it; null when the field is free or out of view. */
  const hitInstead = (e: Element): Element | null => {
    const r = e.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    if (r.width === 0 || r.height === 0 || x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) return null;
    const hit = at(x, y);
    if (!hit || dom.contains(e, hit) || dom.contains(hit, e)) return null;
    return Array.from((e as HTMLInputElement).labels ?? []).some((l) => dom.contains(l, hit)) ? null : hit;
  };
  const pageFields = (): Element[] =>
    all('input:not([type=hidden]):not([type=button]):not([type=submit]):not([type=reset]), select, textarea, [role="combobox"], [contenteditable="true"]').filter(
      (e) => shown(e) && !inCookieBanner(e) && !inChrome(e) && !notOurs(e),
    );
  /** A large fixed layer over several fields that says it is no dialog. */
  const layerOverFields = (): Element | null => {
    const fields = pageFields();
    const found = new Map<Element, number>();
    for (const f of fields.slice(0, 60)) {
      for (let e: Element | null = hitInstead(f); e && e !== document.body && e !== document.documentElement; e = up(e)) {
        if (window.getComputedStyle(e).position !== "fixed" || dom.contains(e, f) || inCookieBanner(e)) continue;
        const r = e.getBoundingClientRect();
        if (r.width * r.height >= window.innerWidth * window.innerHeight * 0.4) found.set(e, (found.get(e) ?? 0) + 1);
        break;
      }
    }
    return [...found].find(([, n]) => n >= 2)?.[0] ?? null;
  };
  // As drawn: slotted and shadow content included, styles and scripts left out.
  const drawn = (n: Node, depth: number): string =>
    n.nodeType === 3 ? n.textContent || "" : n.nodeType === 1 && depth < 20 && !/^(STYLE|SCRIPT|SVG|NOSCRIPT)$/i.test((n as Element).tagName) ? dom.nodes(n).map((c) => drawn(c, depth + 1)).join(" ") : "";
  /** The dialog lying over the middle of the page, if any (a cookie banner and a chat bubble in a corner do not). */
  const dialogOver = (): Record<string, unknown> | null => {
    const boxes = all('[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open]').filter((e) => {
      if (!shown(e) || offScreen(e) || inCookieBanner(e) || chatted(e) || window.getComputedStyle(e).visibility === "hidden") return false;
      // A closed flyout: hidden from readers and holding nothing.
      if (attr(e, "aria-hidden") === "true" && !dom.first("input, select, textarea, button, a", e) && clean(e.textContent) === "") return false;
      const r = e.getBoundingClientRect();
      return attr(e, "aria-modal") === "true" || (r.left <= window.innerWidth / 2 && r.right >= window.innerWidth / 2 && r.top <= window.innerHeight / 2 && r.bottom >= window.innerHeight / 2);
    });
    // The last in the page is the one drawn on top.
    const middle = at(window.innerWidth / 2, window.innerHeight / 2);
    const box = [...boxes].reverse().find((e) => middle !== null && dom.contains(e, middle)) ?? boxes[boxes.length - 1] ?? layerOverFields();
    if (!box) return null;
    const outside = pageFields().filter((f) => !dom.contains(box, f));
    const covered = outside.filter((f) => {
      const hit = hitInstead(f);
      return hit !== null && (dom.contains(box, hit) || /backdrop|overlay|scrim|mask|modal/i.test(`${hit.id} ${attr(hit, "class")}`));
    }).length;
    const heading = dom.first('h1, h2, h3, h4, [role="heading"]', box);
    const buttons = dom.all('a, button, [role="button"], input[type="button"], input[type="submit"]', box).filter(shown);
    const files = dom.all('input[type="file"]', box);
    const only = files.length === 1 ? aidOf(files[0]!) : "";
    return {
      uploads: files.length,
      // The page's fields that are in the dialog (mail-code.ts looks at those alone).
      inside: pageFields().filter((f) => dom.contains(box, f)).slice(0, 40).map((f) => attr(f, "data-applyos-aid")).filter(Boolean),
      others: dom.all('input:not([type=hidden]):not([type=file]):not([type=button]):not([type=submit]), select, textarea', box).length,
      ...(only ? { upload: selectorOf(only) } : {}),
      heading: clean(heading ? drawn(heading, 0) : attr(box, "aria-label")).slice(0, 200),
      text: clean(drawn(box, 0)).slice(0, 4000),
      buttons: buttons.slice(0, 40).map((c) => (clean(drawn(c, 0)) || clean((c as HTMLInputElement).value || attr(c, "aria-label"))).slice(0, 400)).filter(Boolean),
      covers: covered > 0 || coversViewport(box) ? outside.length : 0,
      boxes: dom.all('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]), select, textarea', box).filter(shown).length,
      filled: dom.all("input, select, textarea", box).some((e) => {
        const i = e as HTMLInputElement;
        if (/^(hidden|button|submit|reset|image)$/.test(i.type)) return false;
        return i.type === "radio" || i.type === "checkbox" ? i.checked : i.type === "file" ? (i.files?.length ?? 0) > 0 : i.value.trim() !== "";
      }),
    };
  };
  const overlayOf = (el: Element): Record<string, unknown> | null => {
    const box = coveringBox(el);
    if (!box) return null;
    const text = clean(drawn(box, 0));
    const others = dom.all('a, button, [role="button"], input[type="button"], input[type="submit"]', box).filter((c) => c !== el && shown(c));
    return {
      name: clean(attr(el, "aria-label") || attr(el, "title")).slice(0, 400),
      text: text.slice(0, 4000),
      // A field, a check, or more words than can be read: not a notice to close.
      blocked:
        text.length > 4000 || others.length > 40 ||
        dom.all('input:not([type=hidden]), select, textarea, iframe, [contenteditable="true"], [role="combobox"], [role="checkbox"], [role="radio"], [data-applyos-captcha], .g-recaptcha, .h-captcha, .cf-turnstile', box).length > 0,
      choices: others.slice(0, 40).map((c) => (clean(drawn(c, 0)) || clean(`${(c as HTMLInputElement).value || attr(c, "aria-label")}`)).slice(0, 400)).filter(Boolean),
    };
  };
  const controls: Record<string, unknown>[] = [];
  // A component drawn as a button with no real one inside (<sdf-button>) is still one, in a pop-up over the page.
  const bareButtons = FLAT.filter((e) => /-button$/i.test(e.tagName) && !e.matches('[role="button"]') && !dom.first('button, a, [role="button"], input', e) && coveringBox(e) !== null);
  const clickables = [...all('a, button, [role="button"], [role="tab"], input[type="button"], input[type="submit"]'), ...bareButtons]
    // A component with a button's role around its real button is listed once, through the button.
    .filter((el) => !done.has(el) && !el.hasAttribute("aria-pressed") && shown(el) && !offScreen(el) && !(el.shadowRoot && dom.first("button, a", el)));
  // Workday's Back / Save and Continue / Submit bar is a footer, but it is the application's own.
  const wdFooter = (el: Element): boolean => wd && /^(pageFooter|bottom-navigation)/.test(attr(el, "data-automation-id"));
  // So is an action bar written as a footer inside the page's own content: buttons, no links.
  const actionBar = (el: Element): boolean => {
    const footer = closest(el, "footer");
    const above = footer ? up(footer) : null;
    return !!footer && !!above && closest(above, 'main, form, [role="main"], [role="dialog"]') !== null && dom.first("a[href]", footer) === null && !closest(above, 'nav, header, footer, [role="search"], [role="navigation"]');
  };
  const regionOf = (el: Element): string => (inCookieBanner(el) ? "cookie" : inChrome(el) && !wdFooter(el) && !actionBar(el) ? "chrome" : "main");
  // Page content first, so a long menu never crowds it out.
  const ordered = [...clickables.filter((el) => regionOf(el) !== "chrome"), ...clickables.filter((el) => regionOf(el) === "chrome")];
  for (const el of ordered) {
    if (controls.length >= arg.maxControls) break;
    const text = controlText(el);
    if (!text || SIDE_BUTTON.test(text) || chatted(el)) continue;
    const form = (el as HTMLButtonElement).form || closest(el, "form");
    const declared = hostType(el);
    // Inside a shadow root a button has no form of its own: only what it or its component declares makes it a submit.
    const submits =
      declared === "submit" ||
      (declared !== "button" && form !== null && (el as HTMLButtonElement).type === "submit" && ((el as HTMLButtonElement).form !== null || attr(el, "type").toLowerCase() === "submit" || el.tagName === "INPUT"));
    const anchor = el.tagName === "A" ? (el as HTMLAnchorElement) : null;
    const leaves = anchor !== null && /^https?:/i.test(anchor.href) && !(attr(el, "href") || "#").startsWith("#");
    const aid = aidOf(el);
    const overlay = overlayOf(el);
    controls.push({
      ...(overlay ? { overlay } : {}),
      aid,
      selector: selectorOf(aid),
      role: attr(el, "role") === "tab" ? "tab" : anchor ? "link" : "button",
      text,
      type: submits ? "submit" : "button",
      href: anchor && leaves ? anchor.href.slice(0, 4000) : null,
      region: regionOf(el),
      ...(dom.host(el) ? { inShadow: true } : {}),
      // Workday's "Add" sits in its section's group; the nearest heading would be a date's legend inside the last entry.
      section: (wd ? byIds(el.closest('[role="group"][aria-labelledby]')?.getAttribute("aria-labelledby") || "", el).slice(0, 200) : "") || sectionOf(el),
      inForm: form !== null ? all(NATIVE, form).some((f) => shown(f) && !notOurs(f)) : declared === "submit",
      ...(closest(el, '[role="menu"], [role="menuitem"], .dropdown-menu') !== null ? { menu: true } : {}),
      disabled: (el as HTMLButtonElement).disabled === true || attr(el, "aria-disabled") === "true",
    });
  }

  const WD_ERRORS = wd ? ', [data-automation-id="errorMessage"], [data-automation-id="inputAlert"]' : "";
  const errors = all('[role="alert"], [class*="error" i], [id*="error" i]' + WD_ERRORS)
    .filter((el) => shown(el) && !offScreen(el) && !inCookieBanner(el) && !dom.first("input, select, textarea, button", el))
    .map((el) => textContent(el))
    .filter((t) => t.length > 2 && t.length <= 200);
  const title = clean(document.title).slice(0, 200);
  const shownHeadings = headings.filter((h) => shown(h) && !offScreen(h) && !inCookieBanner(h)).slice(0, 12).map((h) => textOf(h).slice(0, 200));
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

  const jobCountries: string[] = [];
  const countriesOf = (node: unknown, depth: number): void => {
    if (!node || typeof node !== "object" || depth > 6 || jobCountries.length >= 10) return;
    const o = node as Record<string, unknown>;
    const country = o.addressCountry;
    const name = typeof country === "string" ? country : (country as { name?: unknown } | undefined)?.name;
    if (typeof name === "string" && name.trim()) jobCountries.push(clean(name).slice(0, 80));
    for (const [key, value] of Object.entries(o)) if (key !== "hiringOrganization") countriesOf(value, depth + 1);
  };
  for (const script of Array.from(document.querySelectorAll('script[type="application/ld+json"]'))) {
    try {
      const data: unknown = JSON.parse(script.textContent || "");
      for (const item of Array.isArray(data) ? data : [data]) {
        const posting = item as { "@type"?: unknown; jobLocation?: unknown } | null;
        if (posting && posting["@type"] === "JobPosting") countriesOf(posting.jobLocation, 0);
      }
    } catch {
      /* not readable: says nothing */
    }
  }

  return {
    ...(jobCountries.length > 0 ? { jobCountries } : {}),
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
    title,
    headings: shownHeadings,
    reviewPage,
    iframes: iframes.slice(0, 30),
    // A sign-in box in the site header is not a wall.
    password: all('input[type="password"]').some((p) => shown(p) && !offScreen(p) && !inChrome(p)),
    captcha: all(captchaSelector).length > 0,
    challenge: all(captchaSelector).some((e) => {
      const r = e.getBoundingClientRect();
      return shown(e) && r.width >= 100 && r.height >= 40 && !closest(e, ".grecaptcha-badge") && attr(e, "data-size") !== "invisible" && window.getComputedStyle(e).visibility !== "hidden";
    }),
    ...((dialog) => (dialog ? { dialog } : {}))(dialogOver()),
    shadowHosts: FLAT.filter((e) => e.shadowRoot !== null).length,
    newPassword:
      all('input[type="password"]').filter(shown).length > 1 || all('input[autocomplete="new-password"]').some(shown) ||
      headings.some((h) => shown(h) && /(set.?up|create|choose|set) (your |a )?(new )?password/i.test(textOf(h))),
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
