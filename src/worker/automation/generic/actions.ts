import { ListTrace } from "@/domain/form-copy-lists";
import { z } from "zod";
import { abortablePage, ActionError, blurCombobox, fieldShowsValue, GuardedActor, type ActorConfig } from "../greenhouse/actions";
import type { FileUpload, LocatorLike, PageLike } from "../types";
import { FORBIDDEN_TEXT } from "./clicks";
import { installDom, type DomWindow } from "./dom";
import { clickStar, pickDate, setRange } from "./widgets";
import { buttonWords, CODE_BUTTON_RE } from "@/domain/verification-mail";
import { movedIsDone } from "../steady-read";

/**
 * The ONLY code that touches controls on an unknown page. It is GuardedActor (the same fill / select / check / upload /
 * combobox methods, with the same read-back) running on a page wrapper that looks at every element right before it is
 * touched and refuses anything that could submit or navigate: submit/image/reset controls, links, and every button except
 * a combobox option or a toggle button of a field's own aria-pressed group. No Enter, no Tab. The one other click is
 * clickControl, for the controls clicks.ts allows.
 */

export const CONTROL_TEXT = /submit|send|apply|finish|next|continue|review/i;

const targetSchema = z.object({
  found: z.boolean(),
  tag: z.string().max(40),
  /** Effective type: a <button> without a type attribute reads "submit". */
  type: z.string().max(40),
  text: z.string().max(400),
  inLink: z.boolean(),
  /** Effective type of an enclosing button, or "". */
  buttonType: z.string().max(40),
  combo: z.boolean(),
  option: z.boolean(),
  toggle: z.boolean(),
  editable: z.boolean(),
  pressed: z.boolean(),
  value: z.string().max(20_000),
  /** An ARIA radio, or a plain Yes / No button that cannot submit a form; and whether it reads chosen. */
  choice: z.boolean().optional(),
  chosen: z.boolean().optional(),
  /** A button that only opens a custom select's list. */
  opener: z.boolean().optional(),
});
export type Target = z.infer<typeof targetSchema>;

/** Self-contained: it runs inside the page and changes nothing. */
export function inspectTarget(arg: { selector: string }): unknown {
  // Shadow roots are only reachable through the helpers (dom.ts); without them this is the plain document.
  const dom = (window as DomWindow).__applyosDom;
  const el = dom ? dom.first(arg.selector) : document.querySelector<HTMLElement>(arg.selector);
  const none = { found: false, tag: "", type: "", text: "", inLink: false, buttonType: "", combo: false, option: false, toggle: false, editable: false, pressed: false, value: "" };
  if (!el) return none;
  const tag = el.tagName.toLowerCase();
  const type = tag === "input" || tag === "button" ? (el as HTMLInputElement).type : "";
  const role = el.getAttribute("role") || "";
  const above = dom ? dom.up(el) : el.parentElement;
  const button = above ? ((dom ? dom.closest(above, "button") : above.closest("button")) as HTMLButtonElement | null) : null;
  // A component says what its inner button is: a declared submit is one, form or none.
  const host = dom ? dom.host(el) : null;
  const declared = host && (tag === "button" || tag === "input") ? (host.getAttribute("type") || "").toLowerCase() : "";
  let suggests = false;
  for (let h = host, i = 0; dom && h && i < 3; h = dom.host(h), i += 1) suggests ||= /autocomplete|typeahead|autosuggest/i.test(h.tagName);
  const words = (n: Node): string => (n.nodeType === 3 ? n.textContent || "" : /^(STYLE|SCRIPT)$/.test((n as Element).tagName) ? "" : dom ? dom.nodes(n).map(words).join(" ") : n.textContent || "");
  const siblings = el.parentElement ? Array.from(el.parentElement.children).filter((c) => c.matches("button[aria-pressed]")).length : 0;
  const editable = el.isContentEditable;
  const listBox = tag === "input" ? (dom ? dom.closest(el, '[aria-haspopup="listbox"][aria-owns], [aria-haspopup="listbox"][aria-controls]') : el.closest('[aria-haspopup="listbox"][aria-owns], [aria-haspopup="listbox"][aria-controls]')) : null;
  // A pick-only dropdown with no input of its own; what it shows is its value box, never its open list.
  const boxCombo =
    role === "combobox" && !/^(input|select|textarea|button)$/.test(tag) && ["aria-owns", "aria-controls", "aria-haspopup"].some((n) => el.hasAttribute(n)) &&
    !el.querySelector("input:not([type=hidden]), select, textarea");
  return {
    found: true,
    tag,
    type: declared === "submit" && type === "button" ? "submit" : type,
    text: ((tag === "input" && (type === "button" || type === "submit") ? (el as HTMLInputElement).value : host || el.shadowRoot || (dom && dom.first("slot", el)) ? words(el) : el.textContent) || "").replace(/\s+/g, " ").trim().slice(0, 400),
    ...(boxCombo ? { text: (el.querySelector(".rw-input")?.textContent ?? el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 400) } : {}),
    inLink: (dom ? dom.closest(el, "a") : el.closest("a")) !== null,
    buttonType: button ? button.type : "",
    combo: tag === "input" && (suggests || role === "combobox" || el.hasAttribute("aria-autocomplete") || el.getAttribute("aria-haspopup") === "listbox" || listBox !== null),
    option: role === "option" || el.hasAttribute("data-applyos-opt"),
    toggle: tag === "button" && el.hasAttribute("aria-pressed") && siblings >= 2,
    editable,
    pressed: el.getAttribute("aria-pressed") === "true",
    value: (editable ? el.textContent || "" : "").slice(0, 20_000),
    choice:
      (role === "radio" && tag !== "input") ||
      (tag === "button" && declared !== "submit" && /^\s*(yes|no)\s*$/i.test(el.textContent || "") &&
        (el.getAttribute("type") === "button" || (!el.hasAttribute("type") && (el as HTMLButtonElement).form === null))),
    chosen:
      ["aria-checked", "aria-pressed", "aria-selected", "data-selected"].some((n) => el.getAttribute(n) === "true") ||
      /(^|[\s_-])(selected|active|checked)([\s_-]|$)/i.test(el.getAttribute("class") || ""),
    opener:
      boxCombo ||
      (tag === "button" && el.getAttribute("aria-haspopup") === "listbox" && declared !== "submit" &&
        (el as HTMLButtonElement).getAttribute("type") !== "submit" && (el as HTMLButtonElement).form === null),
  };
}

/**
 * In-page: for a radio or checkbox that does not take a click itself, tags what does: its label, or, where the label
 * holds a link or button, a drawn part of it that holds no link, button, field or text and does not lie under one.
 */
export function markCoveringLabel(arg: { selector: string; untick?: boolean }): boolean {
  const dom = (window as DomWindow).__applyosDom;
  for (const old of dom ? dom.every("[data-applyos-hit]") : Array.from(document.querySelectorAll("[data-applyos-hit]"))) old.removeAttribute("data-applyos-hit");
  const el = (dom ? dom.first(arg.selector) : document.querySelector(arg.selector)) as HTMLInputElement | null;
  const label = el?.labels?.[0];
  if (!el || !label || el.checked !== (arg.untick === true) || dom?.host(el)) return false;
  el.scrollIntoView({ block: "center" });
  const r = el.getBoundingClientRect();
  const style = window.getComputedStyle(el);
  // The input takes its own click, also when it is see-through and lies on top of its label: a plain check().
  const takes = r.width >= 3 && r.height >= 3 && style.visibility !== "hidden";
  if (takes && document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === el) return false;
  const links = Array.from(label.querySelectorAll('a, button, [role="link"], [role="button"]'));
  if (links.length === 0) {
    label.setAttribute("data-applyos-hit", "1");
    return true;
  }
  const busy = 'a, button, input, select, textarea, [role="link"], [role="button"]';
  const spot = Array.from(label.querySelectorAll("*")).find((part) => {
    if (part.closest('a, button, [role="link"], [role="button"]') || part.matches(busy) || part.querySelector(busy) || (part.textContent || "").trim()) return false;
    const box = part.getBoundingClientRect();
    if (box.width < 3 || box.height < 3) return false;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    if (links.some((a) => Array.from(a.getClientRects()).some((c) => x >= c.left && x <= c.right && y >= c.top && y <= c.bottom))) return false;
    const hit = document.elementFromPoint(x, y);
    return hit !== null && label.contains(hit) && !hit.closest('a, button, [role="link"], [role="button"]');
  });
  spot?.setAttribute("data-applyos-hit", "1");
  return spot !== undefined;
}

/**
 * In-page: a drawn dropdown's input can be a sliver, or sit under the value it shows, and then never takes a click
 * itself. Tags the control box around it (this one input, no button or link in it) to take the click instead.
 */
export function markComboControl(arg: { selector: string }): boolean {
  const dom = (window as DomWindow).__applyosDom;
  for (const old of dom ? dom.every("[data-applyos-hit]") : Array.from(document.querySelectorAll("[data-applyos-hit]"))) old.removeAttribute("data-applyos-hit");
  const el = dom ? dom.first(arg.selector) : document.querySelector<HTMLElement>(arg.selector);
  if (!el || el.tagName !== "INPUT" || dom?.host(el)) return false;
  el.scrollIntoView({ block: "center" });
  const r = el.getBoundingClientRect();
  if (r.width >= 3 && r.height >= 3 && document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === el) return false;
  let box = el.parentElement;
  for (let i = 0; box && i < 4 && !/[_-]control($|[\s_-])/i.test(box.getAttribute("class") || ""); i += 1) box = box.parentElement;
  // Chips carry their own remove marks: a click in the middle could take one away.
  if (!box || !/[_-]control($|[\s_-])/i.test(box.getAttribute("class") || "") || box.querySelectorAll("input:not([type=hidden])").length !== 1 || box.querySelector('button, a, select, [class*="multi-value"]')) return false;
  box.setAttribute("data-applyos-hit", "1");
  return true;
}

/** In-page: a button that belongs to no form, so pressing it sends nothing even without a type. */
export function outsideForm(arg: { selector: string }): boolean {
  const dom = (window as DomWindow).__applyosDom;
  const el = dom ? dom.first(arg.selector) : document.querySelector<HTMLElement>(arg.selector);
  if (!el) return false;
  return !(el as HTMLButtonElement).form && !(dom ? dom.closest(el, "form") : el.closest("form"));
}

/** In-page: the button is in the code box's form, or in none (an action bar below it). */
export function sameCodeForm(arg: { field: string; button: string }): boolean {
  const dom = (window as DomWindow).__applyosDom;
  const find = (selector: string) => (dom ? dom.first(selector) : document.querySelector<HTMLElement>(selector));
  const formOf = (el: Element) => (el as HTMLButtonElement).form ?? (dom ? dom.closest(el, "form") : el.closest("form"));
  const field = find(arg.field);
  const button = find(arg.button);
  if (!field || !button) return false;
  const theirs = formOf(button);
  return theirs === null || theirs === formOf(field);
}

/** In-page: notes what is on screen, so that what a click opens can be told apart. */
export function rememberShown(): void {
  const dom = (window as DomWindow).__applyosDom;
  for (const old of dom ? dom.every("[data-applyos-newopt]") : Array.from(document.querySelectorAll("[data-applyos-newopt]"))) old.removeAttribute("data-applyos-newopt");
  for (const e of dom ? dom.all("*") : Array.from(document.querySelectorAll("*"))) {
    if (e.getClientRects().length > 0 && window.getComputedStyle(e).visibility !== "hidden") e.setAttribute("data-applyos-seen", "1");
    else e.removeAttribute("data-applyos-seen");
  }
}

/** In-page: the short texts that appeared since rememberShown, each tagged. */
export function collectNew(): string[] {
  const dom = (window as DomWindow).__applyosDom;
  const texts: string[] = [];
  for (const e of dom ? dom.all("*") : Array.from(document.querySelectorAll("*"))) {
    if (e.hasAttribute("data-applyos-seen") || e.getClientRects().length === 0 || window.getComputedStyle(e).visibility === "hidden") continue;
    const text = (e.textContent || "").replace(/\s+/g, " ").trim();
    const leaf = e.getAttribute("role") === "option" || e.children.length === 0;
    if (!leaf || !text || text.length > 200 || texts.length >= 300 || e.closest("[data-applyos-newopt]")) continue;
    e.setAttribute("data-applyos-newopt", String(texts.length));
    texts.push(text);
  }
  return texts;
}

const TEXT_TYPES: ReadonlySet<string> = new Set(["text", "email", "tel", "url", "number"]);
const BLOCKED_TYPES: ReadonlySet<string> = new Set(["submit", "image", "reset"]);
const CLEAR_KEYS: ReadonlySet<string> = new Set(["ControlOrMeta+a", "Backspace"]);

const takesText = (t: Target) => t.tag === "textarea" || t.editable || (t.tag === "input" && TEXT_TYPES.has(t.type));
const unsafe = (t: Target) => !t.found || t.inLink || BLOCKED_TYPES.has(t.type) || BLOCKED_TYPES.has(t.buttonType);

/** May this element be clicked at all? */
export function mayClick(t: Target): boolean {
  if (unsafe(t)) return false;
  if (t.combo && TEXT_TYPES.has(t.type)) return true;
  if (t.opener) return true;
  if (CONTROL_TEXT.test(t.text)) return false;
  if (t.option) return true;
  return t.toggle && t.type === "button";
}

async function inspect(page: PageLike, selector: string): Promise<Target> {
  await page.evaluate(installDom, undefined);
  const parsed = targetSchema.safeParse(await page.evaluate(inspectTarget, { selector }));
  if (!parsed.success) throw new ActionError("FAILED");
  return parsed.data;
}

function guardedPage(page: PageLike): PageLike {
  const wrap = (selector: string): LocatorLike => {
    const raw = () => page.locator(selector);
    const allow = async (ok: (t: Target) => boolean): Promise<void> => {
      if (!ok(await inspect(page, selector))) throw new ActionError("REFUSED");
    };
    return {
      count: () => raw().count(),
      fill: async (v) => {
        await allow((t) => !unsafe(t) && takesText(t));
        await raw().fill(v);
      },
      click: async (options) => {
        await allow(mayClick);
        if ((await page.evaluate(markComboControl, { selector })) === true) await page.locator('[data-applyos-hit="1"]').click(options);
        else await raw().click(options);
      },
      press: async (key) => {
        if (!CLEAR_KEYS.has(key)) throw new ActionError("REFUSED");
        await allow((t) => !unsafe(t) && takesText(t));
        await raw().press(key);
      },
      // A newline or tab typed key by key would be Enter or Tab.
      pressSequentially: async (v, options) => {
        await allow((t) => !unsafe(t) && takesText(t));
        await raw().pressSequentially(v.replace(/[\r\n\t]+/g, " "), options);
      },
      inputValue: async () => {
        const t = await inspect(page, selector);
        return t.editable ? t.value : raw().inputValue();
      },
      isChecked: () => raw().isChecked(),
      selectOption: async (v) => {
        await allow((t) => !unsafe(t) && t.tag === "select");
        return raw().selectOption(v);
      },
      check: async () => {
        await allow((t) => !unsafe(t) && t.tag === "input" && (t.type === "radio" || t.type === "checkbox"));
        // A drawn radio covers or hides its input: its own label takes the click instead.
        if ((await page.evaluate(markCoveringLabel, { selector })) === true) {
          await page.locator('[data-applyos-hit="1"]').click();
          // A page may take a moment to show it (or draw the group again). check() on a covered input would only
          // wait out the field's time: the read-back says whether it took.
          for (let i = 0; i < 15 && (await raw().count()) > 0 && !(await raw().isChecked()); i += 1) await new Promise((r) => setTimeout(r, 100));
          if ((await raw().count()) === 0) throw new ActionError("NOT_STUCK");
          return;
        }
        await raw().check();
      },
      setInputFiles: async (f) => {
        await allow((t) => !unsafe(t) && t.tag === "input" && t.type === "file");
        await raw().setInputFiles(f);
      },
      nth: (i) => raw().nth(i),
      allTextContents: () => raw().allTextContents(),
      getAttribute: (n) => raw().getAttribute(n),
      locator: (s) => raw().locator(s),
    };
  };
  return {
    url: () => page.url(),
    goto: (u) => page.goto(u),
    content: () => page.content(),
    locator: wrap,
    waitForLoadState: (s) => page.waitForLoadState(s),
    // GuardedActor's menu probes read shadow roots through these.
    evaluate: async (fn, arg) => {
      await page.evaluate(installDom, undefined);
      return page.evaluate(fn, arg);
    },
  };
}

export class GenericActor extends GuardedActor {
  constructor(
    private readonly rawPage: PageLike,
    private readonly config: ActorConfig,
  ) {
    const timeouts = config;
    super(rawPage, timeouts);
    this.widgetSleep = timeouts.sleep;
    // Walking a calendar is many small clicks.
    this.widgetBudget = timeouts.fieldTimeoutMs * 3;
  }

  private readonly widgetSleep: (ms: number) => Promise<void>;
  private readonly widgetBudget: number;

  /** The submit/link guard runs on top of the abort check, so an abort during inspection still stops the action. */
  protected override pageFor(signal: AbortSignal): PageLike {
    return guardedPage(abortablePage(this.rawPage, signal));
  }

  /** The close button of a pop-up over the page (clicks.ts decides which). A button with no type reads "submit". */
  dismissPopup(selector: string): Promise<void> {
    return this.timed(async (_guarded, raw) => {
      const t = await inspect(raw, selector);
      if (!t.found || t.inLink || CONTROL_TEXT.test(t.text) || FORBIDDEN_TEXT.test(t.text)) throw new ActionError("REFUSED");
      if (unsafe(t) && (await raw.evaluate(outsideForm, { selector })) !== true) throw new ActionError("REFUSED");
      await raw.locator(selector).click();
    });
  }

  /** The agree button of a privacy notice (clicks.ts `privacyGate`, under the user's own switch). Never Decline. */
  consentToPrivacy(selector: string): Promise<void> {
    return this.timed(async (_guarded, raw) => {
      const t = await inspect(raw, selector);
      if (!t.found || t.inLink || !/^(consent (&|and) continue|i consent|accept (&|and) continue|agree (&|and) continue)$/i.test(t.text)) throw new ActionError("REFUSED");
      if (unsafe(t) && (await raw.evaluate(outsideForm, { selector })) !== true) throw new ActionError("REFUSED");
      await raw.locator(selector).click();
    });
  }

  /** One option of a yes/no or radio pair made of buttons or ARIA radios; it must then read chosen. */
  clickChoice(selector: string): Promise<void> {
    return this.timed(async (_guarded, raw) => {
      const t = await inspect(raw, selector);
      if (!t.found || t.inLink || !t.choice || CONTROL_TEXT.test(t.text)) throw new ActionError("REFUSED");
      await raw.locator(selector).click();
      if (!(await inspect(raw, selector)).chosen) throw new ActionError("NOT_STUCK");
    });
  }

  /** Opens a pick-only custom select, without typing, and returns its options (and leaves it open). */
  private async openMenu(guarded: PageLike, raw: PageLike, selector: string) {
    const t = await inspect(raw, selector);
    if (!t.opener && !t.combo) throw new ActionError("REFUSED");
    // A list an earlier field left open may lie over this one.
    await raw.evaluate(blurCombobox, undefined);
    if (t.opener) await raw.locator(selector).click();
    else await guarded.locator(selector).click();
    return this.stableMenu(guarded, selector);
  }

  listMenu(selector: string): Promise<string[]> {
    return this.timed(async (guarded, raw) => {
      const { probe, stable } = await this.openMenu(guarded, raw, selector);
      await this.closeMenu(raw, selector);
      return stable ? probe.texts : [];
    }, this.menuBudget());
  }

  /** A second click on the opener closes its list, so it does not cover the next field. */
  private async closeMenu(raw: PageLike, selector: string): Promise<void> {
    const t = await inspect(raw, selector);
    if (t.opener || t.combo) await raw.locator(selector).click();
    await raw.evaluate(blurCombobox, undefined);
  }

  pickFromMenu(selector: string, choose: (texts: string[]) => number | null): Promise<void> {
    const trace = new ListTrace("menu");
    return this.lists.run(selector, trace, () => this.timed(async (guarded, raw) => {
      const { probe, stable } = await this.openMenu(guarded, raw, selector);
      trace.saw("", probe.texts, { empty: probe.noOptions });
      const idx = stable ? choose(probe.texts) : null;
      if (idx === null) {
        await this.closeMenu(raw, selector);
        throw this.noOption(probe);
      }
      const picked = probe.texts[idx] ?? "";
      const option = `[data-applyos-opt="${idx}"]`;
      await guarded.locator(option).click();
      const after = await inspect(raw, selector);
      const shows = after.text.includes(picked) || (await raw.evaluate(fieldShowsValue, { inputSelector: selector })) === true;
      if (!shows) throw new ActionError("NOT_STUCK");
    }, this.menuBudget()));
  }

  /** Types into an autocomplete and clicks the suggestion `choose` names; queries are tried in turn. */
  pickSuggestion(selector: string, queries: readonly string[], choose: (texts: string[]) => number | null): Promise<void> {
    const trace = new ListTrace("combobox", queries);
    return this.lists.run(selector, trace, () => this.timed(async (guarded) => {
      const input = guarded.locator(selector);
      let last = null;
      for (const query of queries) {
        const { probe, stable } = await this.typeQuery(guarded, input, selector, query);
        last = probe;
        trace.saw(query, probe.texts, { empty: probe.noOptions });
        const idx = stable ? choose(probe.texts) : null;
        if (idx === null) continue;
        await this.clickOption(guarded, selector, idx);
        return;
      }
      if (!last) throw new ActionError("NO_OPTION");
      throw this.noOption(last);
    }, this.menuBudget() * queries.length));
  }

  /**
   * A free-text box with suggestions, none of which is the user's: their own text is typed, the list is closed by
   * leaving the box, and the box must still hold exactly that text. Otherwise it is emptied again. "" empties it.
   */
  keepTypedText(selector: string, value: string, redrawn?: () => Promise<unknown>): Promise<void> {
    return this.timed(async (guarded, raw) => {
      const t = await inspect(raw, selector);
      if (t.tag !== "input" || t.opener) throw new ActionError("REFUSED");
      const input = guarded.locator(selector);
      await input.fill(value);
      await raw.evaluate(blurCombobox, undefined);
      // A box that only takes its own suggestions clears or replaces the text a moment after it is left.
      await this.widgetSleep(400);
      // Leaving the box can draw the form anew: the box is marked again before it is read.
      if (redrawn && (await raw.locator(selector).count()) === 0) await redrawn();
      if ((await input.inputValue()) === value) return;
      await input.fill("");
      await raw.evaluate(blurCombobox, undefined);
      const lost = new ActionError("NOT_STUCK");
      lost.causeCode = "NOT_KEPT";
      throw lost;
    });
  }

  private menuBudget(): number {
    return this.config.fieldTimeoutMs + 3 * this.config.optionWaitMs + 2000;
  }

  /**
   * A dropdown the DOM reader could not make out, pointed at by the vision help. The element is inspected first (never
   * anything that could submit or navigate), only what appears after opening it can be chosen, and it must then show it.
   */
  pickFromMarked(selector: string, choose: (texts: string[]) => number | null): Promise<void> {
    return this.timed(async (_guarded, raw) => {
      const harmless = (t: Target) => !unsafe(t) && t.type !== "file" && !CONTROL_TEXT.test(t.text) && !FORBIDDEN_TEXT.test(t.text);
      if (!harmless(await inspect(raw, selector))) throw new ActionError("REFUSED");
      await raw.evaluate(blurCombobox, undefined);
      await raw.evaluate(rememberShown, undefined);
      await raw.locator(selector).click();
      let texts: string[] = [];
      for (let i = 0; i < 10 && texts.length === 0; i++) {
        await this.widgetSleep(200);
        const found = await raw.evaluate(collectNew, undefined);
        texts = Array.isArray(found) ? found.filter((v): v is string => typeof v === "string") : [];
      }
      const idx = choose(texts);
      const option = `[data-applyos-newopt="${idx}"]`;
      if (idx === null || !harmless(await inspect(raw, option))) {
        await raw.locator(selector).click();
        throw new ActionError("NO_OPTION");
      }
      const picked = texts[idx] ?? "";
      await raw.locator(option).click();
      const shows = (await inspect(raw, selector)).text.includes(picked) || (await raw.evaluate(fieldShowsValue, { inputSelector: selector })) === true;
      if (!shows) throw new ActionError("NOT_STUCK");
    }, this.menuBudget());
  }

  /** Clicks one button of a field's own toggle group and checks it reads pressed. */
  clickToggle(selector: string): Promise<void> {
    return this.timed(async (page) => {
      await page.locator(selector).click();
      if (!(await inspect(page, selector)).pressed) throw new ActionError("NOT_STUCK");
    });
  }

  /**
   * A rich text editor (contenteditable, ProseMirror, Quill) is filled on its root like any box. It keeps paragraphs as
   * elements, so what it holds is compared without whitespace.
   */
  override async fillText(selector: string, value: string, kind: "text" | "textarea" | "email" | "tel" | "url"): Promise<void> {
    const rich = await this.timed(async (guarded, raw) => {
      const t = await inspect(raw, selector);
      if (!t.editable || t.tag === "input" || t.tag === "textarea") return false;
      await guarded.locator(selector).fill(value);
      const squash = (v: string) => v.replace(/\s+/g, "");
      if (squash((await inspect(raw, selector)).value) !== squash(value)) throw new ActionError("NOT_STUCK");
      return true;
    });
    if (!rich) await super.fillText(selector, value, kind);
  }

  /** A date box or picker (widgets.ts). */
  /** Takes a tick the site set by itself out again (the autofill box of a resume upload; never the user's answer). */
  untick(selector: string): Promise<void> {
    return this.timed(async (_guarded, raw) => {
      const t = await inspect(raw, selector);
      if (unsafe(t) || t.tag !== "input" || t.type !== "checkbox") throw new ActionError("REFUSED");
      const input = raw.locator(selector);
      if (!(await input.isChecked())) return;
      if ((await raw.evaluate(markCoveringLabel, { selector, untick: true })) === true) await raw.locator('[data-applyos-hit="1"]').click();
      else await input.click();
      if (await input.isChecked()) throw new ActionError("NOT_STUCK");
    });
  }

  fillDate(selector: string, value: string): Promise<void> {
    return this.timed((_guarded, raw) => pickDate(raw, selector, value, this.widgetSleep), this.widgetBudget);
  }

  fillRange(selector: string, value: string): Promise<void> {
    return this.timed((_guarded, raw) => setRange(raw, selector, value));
  }

  clickRating(selector: string): Promise<void> {
    return this.timed((_guarded, raw) => clickStar(raw, selector));
  }

  uploadFile(selector: string, file: FileUpload): Promise<void> {
    return this.uploadResume(selector, file);
  }

  /** Empties a code box again after a code that was not taken. */
  clearCode(selector: string): Promise<void> {
    return this.timed(async (guarded) => {
      await guarded.locator(selector).fill("");
    });
  }

  /**
   * After an emailed code is typed: the code form's own Next / Verify / Continue / Confirm, never anything else, and
   * never a button of another form than the code box's.
   */
  pressCodeButton(fieldSelector: string, buttonSelector: string): Promise<void> {
    return this.timed(async (_guarded, raw) => {
      const t = await inspect(raw, buttonSelector);
      const button = t.tag === "button" || (t.tag === "input" && (t.type === "button" || t.type === "submit"));
      if (!t.found || t.inLink || t.type === "image" || t.type === "reset" || !(button || t.tag === "div" || t.tag === "span") || !CODE_BUTTON_RE.test(buttonWords(t.text))) {
        throw new ActionError("REFUSED");
      }
      if ((await raw.evaluate(sameCodeForm, { field: fieldSelector, button: buttonSelector })) !== true) throw new ActionError("REFUSED");
      await raw.locator(buttonSelector).click();
    });
  }

  /**
   * The one way a button, link or tab is clicked. The caller has classified it with classifyClick (clicks.ts); this looks
   * at the element once more right before the click, on the unguarded (still abortable) page.
   */
  clickControl(selector: string, limitMs?: number): Promise<void> {
    return this.timed(async (_guarded, raw) => {
      const t = await inspect(raw, selector);
      if (!t.found || t.type === "image" || t.type === "reset" || FORBIDDEN_TEXT.test(t.text)) throw new ActionError("REFUSED");
      await raw.locator(selector).click(limitMs ? { timeout: limitMs } : undefined).catch(movedIsDone);
    });
  }
}
