import { z } from "zod";
import { abortablePage, ActionError, GuardedActor, type ActorConfig, singleUse, type SubmitControl } from "../greenhouse/actions";
import { installNameShim } from "../greenhouse-filler";
import type { FileUpload, LocatorLike, PageLike } from "../types";
import { FORBIDDEN_TEXT } from "./clicks";
import { MAX_CONTROLS, MAX_FIELDS, pageScanSchema, scanPage } from "./scan";
import { clickStar, pickDate, setRange } from "./widgets";
import { isForbidden } from "./urls";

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
});
export type Target = z.infer<typeof targetSchema>;

/** Self-contained: it runs inside the page and changes nothing. */
export function inspectTarget(arg: { selector: string }): unknown {
  const el = document.querySelector<HTMLElement>(arg.selector);
  const none = { found: false, tag: "", type: "", text: "", inLink: false, buttonType: "", combo: false, option: false, toggle: false, editable: false, pressed: false, value: "" };
  if (!el) return none;
  const tag = el.tagName.toLowerCase();
  const type = tag === "input" || tag === "button" ? (el as HTMLInputElement).type : "";
  const role = el.getAttribute("role") || "";
  const button = el.parentElement ? el.parentElement.closest("button") : null;
  const siblings = el.parentElement ? Array.from(el.parentElement.children).filter((c) => c.matches("button[aria-pressed]")).length : 0;
  const editable = el.isContentEditable;
  return {
    found: true,
    tag,
    type,
    text: ((tag === "input" && (type === "button" || type === "submit") ? (el as HTMLInputElement).value : el.textContent) || "").replace(/\s+/g, " ").trim().slice(0, 400),
    inLink: el.closest("a") !== null,
    buttonType: button ? button.type : "",
    combo: tag === "input" && (role === "combobox" || el.hasAttribute("aria-autocomplete") || el.getAttribute("aria-haspopup") === "listbox"),
    option: role === "option" || el.hasAttribute("data-applyos-opt"),
    toggle: tag === "button" && el.hasAttribute("aria-pressed") && siblings >= 2,
    editable,
    pressed: el.getAttribute("aria-pressed") === "true",
    value: (editable ? el.textContent || "" : "").slice(0, 20_000),
  };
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
  if (CONTROL_TEXT.test(t.text)) return false;
  if (t.option) return true;
  return t.toggle && t.type === "button";
}

async function inspect(page: PageLike, selector: string): Promise<Target> {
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
      click: async () => {
        await allow(mayClick);
        await raw().click();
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
    evaluate: (fn, arg) => page.evaluate(fn, arg),
  };
}

export class GenericActor extends GuardedActor {
  constructor(
    private readonly rawPage: PageLike,
    timeouts: ActorConfig,
  ) {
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

  /**
   * The one way a button, link or tab is clicked. The caller has classified it with classifyClick (clicks.ts); this looks
   * at the element once more right before the click, on the unguarded (still abortable) page.
   */
  clickControl(selector: string): Promise<void> {
    return this.timed(async (_guarded, raw) => {
      const t = await inspect(raw, selector);
      if (!t.found || t.type === "image" || t.type === "reset" || FORBIDDEN_TEXT.test(t.text)) throw new ActionError("REFUSED");
      await raw.locator(selector).click();
    });
  }
}

const FINAL_SUBMIT_TEXT = /^(submit|submit application|apply|send application)$/i;

/**
 * The single visible submit control of an unknown page that the agent loop ended on as the page to review. Never on
 * LinkedIn or Indeed. Construct it only in auto-submit.ts.
 */
export class GenericSubmitActor {
  constructor(private readonly page: PageLike) {}

  async locate(): Promise<SubmitControl> {
    const selector = await this.find();
    return singleUse(async () => {
      // Looked at again right before the click: the page may have changed since.
      if ((await this.find()) !== selector) throw new ActionError("REFUSED");
      const t = await inspect(this.page, selector);
      if (!t.found || t.inLink || t.type === "reset" || t.type === "image") throw new ActionError("REFUSED");
      await this.page.locator(selector).click();
    });
  }

  private async find(): Promise<string> {
    if (isForbidden(this.page.url())) throw new ActionError("REFUSED");
    await this.page.evaluate(installNameShim, undefined);
    const scan = pageScanSchema.safeParse(await this.page.evaluate(scanPage, { tag: true, max: MAX_FIELDS, maxControls: MAX_CONTROLS }));
    if (!scan.success) throw new ActionError("FAILED");
    const hits = scan.data.controls.filter(
      (c) => c.region === "main" && c.role === "button" && c.href === null && !c.disabled && FINAL_SUBMIT_TEXT.test(c.text.replace(/\s+/g, " ").trim()),
    );
    const [only] = hits;
    if (hits.length !== 1 || !only) throw new ActionError("REFUSED");
    return only.selector;
  }
}
