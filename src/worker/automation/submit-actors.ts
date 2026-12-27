/**
 * Finding the form's own final submit button, for the SubmitActor of each adapter. Those are constructed ONLY in
 * auto-submit.ts: nothing else in the automation can press Submit. The page is read by one in-page scan (open shadow
 * roots included) and the choice is pure (domain/submit-button.ts). Locating changes nothing but a marker attribute.
 */
import { z } from "zod";
import { buttonTexts, chooseSubmit, type NoButtonWhy } from "@/domain/submit-button";
import { APPLICATION_FORM_SELECTOR } from "./greenhouse/enumerate";
import { ActionError, singleUse, type SubmitControl } from "./greenhouse/actions";
import { installNameShim } from "./greenhouse-filler";
import { installDom, type DomWindow } from "./generic/dom";
import { isForbidden } from "./generic/urls";
import type { PageLike } from "./types";

export type { SubmitControl };

const POLL_MS = 250;

const buttonSchema = z.object({
  selector: z.string().max(100),
  text: z.string().max(200),
  aria: z.string().max(200),
  full: z.string().max(200),
  submits: z.boolean(),
  visible: z.boolean(),
  disabled: z.boolean(),
  scope: z.enum(["app", "near", "other", "none"]),
  after: z.boolean(),
  form: z.number().int().nonnegative(),
  excluded: z.boolean(),
  link: z.boolean().optional(),
});
export const submitScanSchema = z.object({ hasApp: z.boolean(), buttons: z.array(buttonSchema).max(300) });

/** In-page. Self-contained; `installDom` must have run. `tag` marks each button so it can be clicked. */
export function scanSubmitButtons(arg: { formSelector: string | null; tag: boolean }): unknown {
  const dom = (window as DomWindow).__applyosDom;
  if (!dom) return null;
  const clean = (s: string | null | undefined): string => (s || "").replace(/\s+/g, " ").trim();
  const attr = (el: Element, n: string): string => el.getAttribute(n) || "";
  const chain = (el: Element): Element[] => {
    const out: Element[] = [];
    for (let e: Element | null = el; e; e = dom.up(e)) out.push(e);
    return out;
  };
  const top = (e: Element | null): boolean => !e || e === document.body || e === document.documentElement;
  const visible = (el: Element): boolean => {
    for (const e of chain(el)) {
      const st = window.getComputedStyle(e);
      if (st.display === "none" || st.visibility === "hidden" || st.opacity === "0") return false;
      if (e.hasAttribute("hidden") || e.hasAttribute("inert") || attr(e, "aria-hidden") === "true") return false;
    }
    if (el.getClientRects().length === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1 && r.right + window.scrollX > 0 && r.bottom + window.scrollY > 0;
  };
  const formOf = (el: Element): Element | null => (el as HTMLInputElement).form || dom.closest(el, "form");
  const cookie = (el: Element): boolean =>
    chain(el).some((e) => !top(e) && /cookie|onetrust|cc-window|cc-banner|cky-|truste|cookiebot/i.test(`${e.id} ${attr(e, "class")} ${attr(e, "aria-label")}`));
  const captcha = (el: Element): boolean =>
    /captcha/i.test(el.id) || chain(el).slice(1).some((e) => /(^|\s)(g-recaptcha|h-captcha|grecaptcha-badge)(\s|$)/i.test(attr(e, "class")));
  const navigation = 'nav, header, [role="navigation"], [role="search"]';

  // ---- the fields that hold something: where they are is where the application is ----
  const filled = dom.all("input, select, textarea").filter((el) => {
    const input = el as HTMLInputElement;
    if (/^(hidden|submit|button|reset|image|search|password)$/.test(input.type) || cookie(el) || dom.closest(el, navigation)) return false;
    if (input.type === "checkbox" || input.type === "radio") return input.checked && !input.defaultChecked;
    if (input.type === "file") return !!input.files && input.files.length > 0;
    if (el.tagName === "SELECT") return (el as unknown as HTMLSelectElement).selectedIndex > 0 && input.value !== "";
    return input.value.trim() !== "";
  });
  let root: Element | null = arg.formSelector ? dom.first(arg.formSelector) : null;
  if (!root && filled.length > 0) {
    const groups = new Map<Element | null, Element[]>();
    for (const f of filled) groups.set(formOf(f), [...(groups.get(formOf(f)) || []), f]);
    const most = Math.max(...Array.from(groups.values(), (g) => g.length));
    const best = Array.from(groups).filter(([, g]) => g.length === most);
    // Two places filled alike: which is the application is not known.
    if (best.length === 1) {
      const [form, members] = best[0]!;
      root = form || chain(members[0]!).find((e) => members.every((m) => dom.contains(e, m))) || null;
    }
  }
  const isForm = root?.tagName === "FORM";

  const every = dom.all('button, input[type="submit"], input[type="button"], [role="button"], a').filter(
    // A link counts only where it goes nowhere: one with an address is a way elsewhere.
    (el) => el.tagName !== "A" || attr(el, "role") === "button" || /^(#?$|javascript:)/i.test(attr(el, "href").trim()),
  );
  const clickables = every.filter((el) => !every.some((o) => o !== el && dom.contains(el, o)));
  const srOnly = (e: Element): boolean => {
    const st = window.getComputedStyle(e);
    if (st.display === "none" || st.visibility === "hidden") return true;
    const clipped = st.clip === "rect(0px, 0px, 0px, 0px)" || /inset\((50|100)%/.test(st.clipPath);
    const r = e.getBoundingClientRect();
    return st.position === "absolute" && (clipped || r.width <= 1 || r.height <= 1);
  };
  const words = (node: Node, all: boolean): string => {
    if (node.nodeType === 3) return node.textContent || "";
    if (node.nodeType !== 1) return "";
    const e = node as Element;
    if (/^(style|script|svg)$/i.test(e.tagName)) return "";
    if (!all && (attr(e, "aria-hidden") === "true" || /material-(icons|symbols)/i.test(attr(e, "class")) || srOnly(e))) return "";
    return dom.nodes(e).map((n) => words(n, all)).join(" ");
  };
  const inside = (el: Element, all: boolean): string => dom.nodes(el).map((n) => words(n, all)).join(" ");

  const forms: Element[] = [];
  let counter = 0;
  const buttons = clickables.map((el) => {
    const input = el.tagName === "INPUT";
    const form = formOf(el);
    if (form && !forms.includes(form)) forms.push(form);
    let scope: "app" | "near" | "other" | "none" = "none";
    if (root) {
      const shares = chain(el).some((e) => !top(e) && dom.contains(e, root!));
      if (form && isForm) scope = form === root ? "app" : "other";
      else if (form) scope = dom.contains(root, form) || dom.contains(form, root) ? "app" : "other";
      else if (dom.contains(root, el)) scope = "app";
      else scope = shares || top(root) ? "near" : "none";
    }
    const footer = dom.closest(el, "footer");
    const above = footer ? dom.up(footer) : null;
    const actionBar = !!footer && !!above && dom.closest(above, 'main, form, [role="main"], [role="dialog"]') !== null && dom.first("a[href]", footer) === null;
    const chrome = dom.closest(el, navigation) !== null || (footer !== null && !actionBar);
    // A subscribe, job alert or search box of its own.
    const aside = !!form && form !== root && /subscri|newsletter|job.?alert|search/i.test(`${form.id} ${attr(form, "class")} ${attr(form, "action")} ${attr(form, "aria-label")} ${attr(form, "role")} ${form.textContent || ""}`);
    const link = dom.closest(el, "a[href]");
    const leaves = !!link && !/^(#?$|javascript:)/i.test(attr(link, "href").trim());
    const type: string = (el as HTMLInputElement).type || "";
    let selector = "";
    if (arg.tag) {
      let mark = attr(el, "data-applyos-submit");
      if (!mark) {
        while (dom.first(`[data-applyos-submit="s${counter + 1}"]`)) counter += 1;
        mark = `s${(counter += 1)}`;
        el.setAttribute("data-applyos-submit", mark);
      }
      selector = `[data-applyos-submit="${mark}"]`;
    }
    return {
      selector,
      text: clean(input ? (el as HTMLInputElement).value : inside(el, false)).slice(0, 200),
      aria: clean(attr(el, "aria-label")).slice(0, 200),
      full: clean(input ? (el as HTMLInputElement).value : inside(el, true)).slice(0, 200),
      submits: form !== null && type === "submit",
      visible: visible(el),
      disabled: el.matches(":disabled") || chain(el).some((e) => attr(e, "aria-disabled") === "true"),
      scope,
      after: filled.length > 0 && !!(filled[0]!.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING),
      form: form ? forms.indexOf(form) + 1 : 0,
      ...(el.tagName === "A" && attr(el, "role") !== "button" ? { link: true } : {}),
      excluded: type === "reset" || type === "image" || leaves || cookie(el) || captcha(el) || aside || (chrome && scope !== "app"),
    };
  });
  return { hasApp: root !== null && filled.length > 0, buttons: buttons.slice(0, 300) };
}

/** No single button to press. Nothing was clicked. */
export class NoSubmitButtonError extends ActionError {
  constructor(
    readonly why: NoButtonWhy,
    readonly matches: number,
    readonly disabled: number,
    /** Visible button texts, scrubbed and capped: safe for the log. */
    readonly texts: string[],
  ) {
    super("REFUSED");
  }
}

export interface LocateOptions {
  /** How long to wait for a button that is not there, or not enabled, yet. */
  waitMs?: number;
  signal?: AbortSignal;
  sleep?: (ms: number) => Promise<void>;
  /** False: look only, leave the page as it is (the result cannot be pressed). */
  tag?: boolean;
}

async function find(page: PageLike, formSelector: string | null, tag: boolean) {
  if (isForbidden(page.url())) throw new ActionError("REFUSED");
  await page.evaluate(installNameShim, undefined);
  await page.evaluate(installDom, undefined);
  const scan = submitScanSchema.safeParse(await page.evaluate(scanSubmitButtons, { formSelector, tag }));
  if (!scan.success) throw new ActionError("FAILED");
  const choice = chooseSubmit(scan.data.buttons, scan.data.hasApp);
  if (!choice.ok) {
    throw new NoSubmitButtonError(choice.why, choice.matches, choice.disabled, buttonTexts(scan.data.buttons.filter((b) => b.visible).map((b) => b.text || b.aria)));
  }
  return choice;
}

async function locate(page: PageLike, formSelector: string | null, o: LocateOptions = {}): Promise<SubmitControl> {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const tag = o.tag ?? true;
  let first: Awaited<ReturnType<typeof find>>;
  for (let left = Math.ceil((o.waitMs ?? 0) / POLL_MS); ; left -= 1) {
    o.signal?.throwIfAborted();
    try {
      first = await find(page, formSelector, tag);
      break;
    } catch (e) {
      // Still rendering, or not switched on yet. Several buttons will not sort themselves out.
      if (!(e instanceof NoSubmitButtonError) || e.why === "many" || left <= 0) throw e;
      await sleep(POLL_MS);
    }
  }
  return singleUse(async () => {
    // Looked at again right before the click: the page may have changed since.
    const now = await find(page, formSelector, true);
    if (now.family !== first.family) throw new ActionError("REFUSED");
    await page.locator(now.button.selector).click();
  });
}

export class GreenhouseSubmitActor {
  constructor(private readonly page: PageLike) {}
  locate(o?: LocateOptions): Promise<SubmitControl> {
    return locate(this.page, APPLICATION_FORM_SELECTOR, o);
  }
}

export class AshbySubmitActor {
  constructor(private readonly page: PageLike) {}
  locate(o?: LocateOptions): Promise<SubmitControl> {
    return locate(this.page, null, o);
  }
}

export class LeverSubmitActor {
  constructor(private readonly page: PageLike) {}
  locate(o?: LocateOptions): Promise<SubmitControl> {
    return locate(this.page, "form#application-form", o);
  }
}

/** For the page the agent loop ended on as the one to review. Never on LinkedIn or Indeed (no adapter is). */
export class GenericSubmitActor {
  constructor(private readonly page: PageLike) {}
  locate(o?: LocateOptions): Promise<SubmitControl> {
    return locate(this.page, null, o);
  }
}
