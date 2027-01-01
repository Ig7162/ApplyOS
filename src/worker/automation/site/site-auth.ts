import { z } from "zod";
import type { AckSettings } from "@/domain/acknowledgments";
import { MAPPING_LABEL_MAX } from "@/domain/label-cap";
import type { SiteAccountSystem } from "@/domain/site-account";
import { codePageRefusal } from "@/domain/verification-mail";
import { abortablePage, ActionError } from "../greenhouse/actions";
import { installNameShim } from "../greenhouse-filler";
import { visibleText } from "../mail-code";
import { movedIsDone, steadyRead } from "../steady-read";
import type { PageLike } from "../types";
import { mayAcceptTerms } from "../workday-auth";

/**
 * Accounts on job sites other than Workday. SiteAuthActor is constructed only here and, with workday-auth.ts, is the ONLY
 * code that types a password. It acts only while the page is on the account's exact https host, on a form with exactly one
 * email box and one exactly worded button, posting nowhere else. Never a social button, never a generic click. Nothing it
 * does can put a value, a page text or a Playwright message into an error.
 */

const lookSchema = z.object({
  /** NONE: no password box and not an email step. UNKNOWN: password boxes that are not one of the forms. */
  mode: z.enum(["NONE", "UNKNOWN", "IDENTIFY", "SIGN_IN", "CREATE"]),
  emails: z.number().int(),
  submits: z.number().int(),
  switches: z.number().int(),
  /** Boxes on the page that are none of email, password or tick box. */
  others: z.number().int(),
  foreignAction: z.boolean(),
  boxes: z.array(z.object({ id: z.number().int(), label: z.string().max(MAPPING_LABEL_MAX), required: z.boolean() })).max(10),
  /** The password boxes' smallest maxlength. 0 = none. */
  maxLength: z.number().int(),
  /** What the page says, as flags only. */
  error: z.boolean(),
  exists: z.boolean(),
  verify: z.boolean(),
  captcha: z.boolean(),
});
export type SiteLook = z.infer<typeof lookSchema>;
export type SiteWallKind = "IDENTIFY" | "SIGN_IN" | "CREATE";

/** Self-contained: it runs inside the page and changes nothing but `data-applyos-site` markers. */
export function inspectSiteForm(): unknown {
  const all = (sel: string, root: ParentNode = document): HTMLElement[] => Array.from(root.querySelectorAll<HTMLElement>(sel));
  const clean = (s: string | null | undefined): string => (s || "").replace(/\s+/g, " ").trim();
  const attr = (el: Element, n: string): string => el.getAttribute(n) || "";
  for (const old of all("[data-applyos-site]")) old.removeAttribute("data-applyos-site");

  const shown = (el: Element): boolean => {
    for (let e: Element | null = el; e; e = e.parentElement) {
      const st = window.getComputedStyle(e);
      if (st.display === "none" || st.visibility === "hidden" || e.hasAttribute("hidden")) return false;
    }
    const r = el.getBoundingClientRect();
    return el.getClientRects().length > 0 && r.right + window.scrollX > 0 && r.bottom + window.scrollY > 0;
  };
  const inChrome = (el: Element): boolean => el.closest('nav, header, footer, [role="navigation"]') !== null;
  const usable = (el: Element): boolean =>
    shown(el) && !inChrome(el) && !el.closest('[aria-hidden="true"]') && !(el as HTMLInputElement).disabled;
  const nameOf = (el: Element): string => clean(attr(el, "aria-label") || (el.tagName === "INPUT" ? (el as HTMLInputElement).value : el.textContent)).toLowerCase();
  const named = (sel: string, names: string[]): HTMLElement[] => all(sel).filter((el) => usable(el) && names.includes(nameOf(el)));
  const BUTTONS = 'button, input[type="submit"], input[type="button"], [role="button"]';
  const CREATE = ["create account", "create an account", "register"];
  const SIGN_IN = ["sign in", "log in"];
  const NEXT = ["next", "continue"];

  const captcha =
    document.querySelector('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"], iframe[src*="challenges.cloudflare"], .g-recaptcha, .h-captcha, .cf-turnstile, [data-applyos-captcha]') !== null;
  const alerts = all('[role="alert"], [class*="error" i]').filter(shown).map((el) => clean(el.textContent)).join(" ").trim();
  const flags = {
    error: alerts.length > 0 || all('[aria-invalid="true"]').some(shown),
    exists: /already (exists|in use|registered)|account .{0,40}exists/i.test(alerts),
    verify: /verify your (email|account)|not (yet )?(been )?verified|verification (email|link) (has been |was )?sent/i.test(clean(document.body.innerText)),
    captcha,
  };

  const passwords = all('input[type="password"]').filter(usable);
  const NOT_A_BOX = ["hidden", "submit", "button", "reset", "image", "checkbox", "password"];
  const textBoxes = all('input, select, textarea, [contenteditable="true"]').filter(
    (el) => usable(el) && !(el.tagName === "INPUT" && NOT_A_BOX.includes((attr(el, "type") || "text").toLowerCase())),
  );
  const isEmail = (el: HTMLElement): boolean => {
    const type = (attr(el, "type") || "text").toLowerCase();
    if (el.tagName !== "INPUT" || (type !== "text" && type !== "email")) return false;
    const hint = `${attr(el, "name")} ${el.id} ${attr(el, "autocomplete")}`;
    const labels = Array.from((el as HTMLInputElement).labels || []).map((l) => clean(l.textContent)).join(" ");
    return type === "email" || /e-?mail/i.test(`${hint} ${labels} ${attr(el, "aria-label")}`);
  };
  const emails = textBoxes.filter(isEmail);
  const others = textBoxes.length - emails.length;
  const empty = { emails: emails.length, submits: 0, switches: 0, others, foreignAction: false, boxes: [], maxLength: 0, ...flags };
  if (passwords.length > 2) return { mode: "UNKNOWN", ...empty };

  let mode: "NONE" | "UNKNOWN" | "IDENTIFY" | "SIGN_IN" | "CREATE";
  let submits: HTMLElement[];
  const [first, second] = passwords;
  if (!first) {
    submits = named(BUTTONS, NEXT);
    if (emails.length !== 1 || others !== 0 || submits.length === 0) return { mode: "NONE", ...empty };
    mode = "IDENTIFY";
  } else {
    const create = named(BUTTONS, CREATE);
    const signIn = named(BUTTONS, SIGN_IN);
    // One password box: the button's own words say which form this is. A "Register" button beside "Sign in" is the way over.
    mode = second ? "CREATE" : signIn.length > 0 ? "SIGN_IN" : create.length > 0 ? "CREATE" : "UNKNOWN";
    if (mode === "UNKNOWN") return { mode, ...empty };
    submits = mode === "CREATE" ? create : signIn;
  }

  const anchor: HTMLElement = first ?? (emails[0] as HTMLElement);
  const form = anchor.closest("form");
  const root: Element = form ?? document.body;
  // The button must belong to the same form as the boxes.
  if (form) submits = submits.filter((el) => form.contains(el) || (el as HTMLButtonElement).form === form);

  const switchNames = mode === "CREATE" ? SIGN_IN : mode === "SIGN_IN" ? CREATE : [];
  const switches = named(`${BUTTONS}, a`, switchNames).filter((el) => {
    const href = el.getAttribute("href");
    return !submits.includes(el) && (!href || new URL(href, location.href).origin === location.origin);
  });

  if (emails.length === 1) emails[0]?.setAttribute("data-applyos-site", "email");
  first?.setAttribute("data-applyos-site", "password");
  second?.setAttribute("data-applyos-site", "confirm");
  if (submits.length === 1) submits[0]?.setAttribute("data-applyos-site", "submit");
  if (switches.length === 1) switches[0]?.setAttribute("data-applyos-site", "switch");

  const boxes = all('input[type="checkbox"]', root)
    .filter((el) => {
      const input = el as HTMLInputElement;
      return !input.disabled && !input.checked && !inChrome(el) && (shown(el) || Array.from(input.labels || []).some(shown));
    })
    .slice(0, 10)
    .map((el, id) => {
      el.setAttribute("data-applyos-site", `box-${id}`);
      const text =
        Array.from((el as HTMLInputElement).labels || []).map((l) => clean(l.textContent)).join(" ") ||
        attr(el, "aria-label") || clean(attr(el, "aria-labelledby").split(/\s+/).map((i) => document.getElementById(i)?.textContent || "").join(" ")) ||
        clean(el.parentElement?.parentElement?.textContent);
      const whole = clean(text).slice(0, 2000); // MAPPING_LABEL_MAX
      const required = el.hasAttribute("required") || attr(el, "aria-required") === "true" || /\*|terms|agree|consent|privacy|acknowledg|i have read/i.test(whole);
      return { id, label: whole, required };
    });

  const targets = [form?.getAttribute("action"), submits[0]?.getAttribute("formaction")];
  const foreignAction =
    targets.some((a) => Boolean(a) && new URL(a ?? "", location.href).origin !== location.origin) ||
    // A GET form would put what is typed into the address.
    (form?.getAttribute("method") || "").toLowerCase() === "get";
  const limits = passwords.map((p) => (p as HTMLInputElement).maxLength).filter((n) => n > 0);
  return {
    mode, emails: emails.length, submits: submits.length, switches: switches.length, others, foreignAction, boxes,
    maxLength: limits.length > 0 ? Math.min(...limits) : 0, ...flags,
  };
}

const parseLook = async (page: PageLike): Promise<SiteLook> => {
  await page.evaluate(installNameShim, undefined);
  return lookSchema.parse(await page.evaluate(inspectSiteForm, undefined));
};

/** Read-only. Null while the page cannot be read. */
export async function lookAtSiteWall(page: PageLike): Promise<SiteLook | null> {
  try {
    const look = await steadyRead(page, () => parseLook(page));
    // A page that words itself as a check for a person is left alone.
    if (look.mode !== "NONE" && codePageRefusal(await visibleText(page)) === "human_check") return { ...look, mode: "UNKNOWN" };
    return look;
  } catch {
    return null;
  }
}

const clear = (l: SiteLook): boolean => l.emails === 1 && l.submits === 1 && l.others === 0 && !l.foreignAction;

/**
 * Whether ApplyOS can do something here, so that the card may be offered. A sign-in form needs a saved account or one way
 * to the create form. The email step is Oracle's and iCIMS's only; an Oracle password page is Oracle's own login.
 */
export function wallOffered(look: SiteLook, system: SiteAccountSystem, saved: boolean): SiteWallKind | null {
  if (!clear(look)) return null;
  if (look.mode === "IDENTIFY") return system === "generic" ? null : "IDENTIFY";
  if (system === "oracle") return null;
  if (look.mode === "CREATE") return "CREATE";
  return look.mode === "SIGN_IN" && (saved || look.switches === 1) ? "SIGN_IN" : null;
}

export interface SitePage {
  page: PageLike;
  /** The account's host: every action requires the page to be on exactly this https host. */
  host: string;
  signal: AbortSignal;
  sleep: (ms: number) => Promise<void>;
  settle: () => Promise<void>;
}

export interface SiteCredentials {
  email: string;
  password: string;
}

const marked = (name: string): string => `[data-applyos-site="${name}"]`;

function onHost(url: string, host: string): boolean {
  if (!URL.canParse(url)) return false;
  const u = new URL(url);
  return u.protocol === "https:" && u.port === "" && u.username === "" && u.password === "" && u.hostname === host;
}

class SiteAuthActor {
  private readonly page: PageLike;
  constructor(private readonly ctx: SitePage) {
    this.page = abortablePage(ctx.page, ctx.signal);
  }

  /** Playwright messages can quote what was typed: nothing but a code leaves here. */
  private async guarded<T>(work: () => Promise<T>): Promise<T> {
    this.ctx.signal.throwIfAborted();
    if (!onHost(this.page.url(), this.ctx.host)) throw new ActionError("REFUSED");
    try {
      return await work();
    } catch (e) {
      this.ctx.signal.throwIfAborted();
      throw e instanceof ActionError ? e : new ActionError("FAILED");
    }
  }

  read(): Promise<SiteLook> {
    return this.guarded(() => steadyRead(this.page, () => parseLook(this.page), { signal: this.ctx.signal }));
  }

  /** The form as expected, looked at again right before it is acted on. */
  async require(mode: SiteWallKind): Promise<SiteLook> {
    const look = await this.read();
    if (look.mode !== mode || !clear(look)) throw new ActionError("REFUSED");
    if (codePageRefusal(await visibleText(this.page)) === "human_check") throw new ActionError("REFUSED");
    return look;
  }

  async fill(mode: SiteWallKind, email: string, password?: string): Promise<void> {
    await this.require(mode);
    const values: Array<[string, string]> = [["email", email]];
    if (password !== undefined) {
      values.push(["password", password]);
      if (mode === "CREATE" && (await this.guarded(() => this.page.locator(marked("confirm")).count())) > 0) values.push(["confirm", password]);
    }
    for (const [name, value] of values) await this.guarded(() => this.page.locator(marked(name)).fill(value));
  }

  async tick(id: number): Promise<void> {
    await this.guarded(() => this.page.locator(marked(`box-${id}`)).check());
  }

  async submit(mode: SiteWallKind): Promise<void> {
    await this.require(mode);
    await this.guarded(() => this.page.locator(marked("submit")).click().catch(movedIsDone));
  }

  /** From one password form to the other, by the one control that says so. */
  async switchTo(mode: "SIGN_IN" | "CREATE"): Promise<boolean> {
    let look = await this.read();
    if (look.mode === mode) return true;
    if (look.mode !== (mode === "CREATE" ? "SIGN_IN" : "CREATE") || look.switches !== 1) return false;
    await this.guarded(() => this.page.locator(marked("switch")).click().catch(movedIsDone));
    await this.ctx.settle();
    for (let i = 0; i < 10 && look.mode !== mode; i++) {
      await this.ctx.sleep(500);
      look = (await this.tryRead()) ?? look;
    }
    return look.mode === mode;
  }

  /** Null while the page cannot be read because it is navigating. Leaving the host still throws. */
  async tryRead(): Promise<SiteLook | null> {
    try {
      return await this.read();
    } catch (e) {
      if (e instanceof ActionError && e.code === "FAILED") return null;
      throw e;
    }
  }

  /** Ticks the required boxes the user's permissions cover; false when one is left to them. */
  async acceptTerms(settings: AckSettings): Promise<boolean> {
    let mine = false;
    for (const box of (await this.read()).boxes) {
      if (!box.required) continue;
      if (mayAcceptTerms(box.label, settings)) await this.tick(box.id);
      else mine = true;
    }
    return !mine;
  }
}

const POLLS = 20;
const POLL_MS = 500;

/** After a press: reads until `done` names an outcome. Leaving the host ends it with `left`. */
async function watch<T>(actor: SiteAuthActor, ctx: SitePage, done: (look: SiteLook) => T | null, left: T, never: T): Promise<T> {
  try {
    await ctx.settle();
    for (let i = 0; i < POLLS; i++) {
      const look = await actor.tryRead();
      const out = look ? done(look) : null;
      if (out !== null) return out;
      await ctx.sleep(POLL_MS);
    }
  } catch (e) {
    if (!(e instanceof ActionError)) throw e;
    if (e.code === "REFUSED") return left;
  }
  return never;
}

const attempt = async <T>(work: () => Promise<T>, otherwise: T): Promise<T> => {
  try {
    return await work();
  } catch (e) {
    if (e instanceof ActionError) return otherwise;
    throw e;
  }
};

export type IdentifyResult = "OK" | "TERMS" | "CAPTCHA" | "UNAVAILABLE";

/** The email step: the email, the permitted boxes and Next. The emailed code that may follow is the inbox's rules. */
export async function identifyOnSite(ctx: SitePage, email: string, settings: AckSettings): Promise<IdentifyResult> {
  const actor = new SiteAuthActor(ctx);
  return attempt<IdentifyResult>(async () => {
    await actor.fill("IDENTIFY", email);
    if (!(await actor.acceptTerms(settings))) return "TERMS";
    if ((await actor.read()).captcha) return "CAPTCHA";
    await actor.submit("IDENTIFY");
    return watch<IdentifyResult>(actor, ctx, (l) => (l.captcha ? "CAPTCHA" : l.mode !== "IDENTIFY" ? "OK" : l.error ? "UNAVAILABLE" : null), "OK", "UNAVAILABLE");
  }, "UNAVAILABLE");
}

/** LEFT: the press took the page to another host, so nothing is known either way. */
export type SiteSignInResult = "OK" | "LEFT" | "FAILED" | "UNVERIFIED" | "CAPTCHA" | "UNAVAILABLE";

export async function signInToSite(ctx: SitePage, credentials: SiteCredentials): Promise<SiteSignInResult> {
  const actor = new SiteAuthActor(ctx);
  const pressed = await attempt<SiteSignInResult | null>(async () => {
    if ((await actor.read()).captcha) return "CAPTCHA";
    if (!(await actor.switchTo("SIGN_IN"))) return "UNAVAILABLE";
    await actor.fill("SIGN_IN", credentials.email, credentials.password);
    await actor.submit("SIGN_IN");
    return null;
  }, "UNAVAILABLE");
  if (pressed) return pressed;
  return watch<SiteSignInResult>(actor, ctx, (l) => {
    if (l.error) return l.verify ? "UNVERIFIED" : "FAILED";
    if (l.mode === "NONE" || l.mode === "IDENTIFY") return l.verify ? "UNVERIFIED" : "OK";
    return l.captcha ? "CAPTCHA" : null;
  }, "LEFT", "FAILED");
}

export type SiteCreateResult =
  /** Pressed, and the form is gone: the email may still have to be verified. */
  | "CREATED"
  /** Filled, but a box or a CAPTCHA leaves the button to the user. */
  | "TERMS"
  | "CAPTCHA"
  | "EXISTS"
  | "REJECTED"
  /** Not a form this code knows: nothing was typed or saved. */
  | "UNAVAILABLE";

/** Shorter than this and the password would not be worth keeping. */
const MIN_PASSWORD_BOX = 12;

/**
 * `save` stores the new account and returns its credentials (at most `maxLength` characters of password; 0 = no limit).
 * It is called only with the create form in front of us, and BEFORE anything is typed.
 */
export async function createSiteAccountOnPage(
  ctx: SitePage,
  save: (maxLength: number) => Promise<SiteCredentials | null>,
  settings: AckSettings,
): Promise<SiteCreateResult> {
  const actor = new SiteAuthActor(ctx);
  const maxLength = await attempt<number | null>(async () => {
    if (!(await actor.switchTo("CREATE"))) return null;
    const look = await actor.require("CREATE");
    return look.maxLength > 0 && look.maxLength < MIN_PASSWORD_BOX ? null : look.maxLength;
  }, null);
  if (maxLength === null) return "UNAVAILABLE";
  const credentials = await save(maxLength);
  if (!credentials) return "UNAVAILABLE";
  const pressed = await attempt<SiteCreateResult | null>(async () => {
    await actor.fill("CREATE", credentials.email, credentials.password);
    if (!(await actor.acceptTerms(settings))) return "TERMS";
    if ((await actor.read()).captcha) return "CAPTCHA";
    await actor.submit("CREATE");
    return null;
  }, "REJECTED");
  if (pressed) return pressed;
  return watch<SiteCreateResult>(actor, ctx, (l) => {
    if (l.exists) return "EXISTS";
    if (l.captcha) return "CAPTCHA";
    if (l.mode === "CREATE") return l.error ? "REJECTED" : null;
    return "CREATED";
  }, "CREATED", "REJECTED");
}

/** Read-only: the create form is still in front of us, so no account was made. */
export async function siteCreateFormShowing(page: PageLike): Promise<boolean> {
  return (await lookAtSiteWall(page))?.mode === "CREATE";
}
