import { MAPPING_LABEL_MAX } from "@/domain/label-cap";
import { z } from "zod";
import { ackAllowed, ackCategories, type AckSettings } from "@/domain/acknowledgments";
import { RESEND_VERIFICATION_RE } from "@/domain/verification-mail";
import { workdayTenantHost } from "@/domain/workday-account";
import { abortablePage, ActionError } from "./greenhouse/actions";
import { installNameShim } from "./greenhouse-filler";
import type { PageLike, WorkdayCredentials } from "./types";
import { movedIsDone, steadyRead } from "./steady-read";

/**
 * Workday sign-in and account creation. WorkdayAuthActor is constructed only here and is the ONLY code that types into
 * a password field, and only while the page is on the exact https host of the tenant the account belongs to. It clicks
 * the form's single "Create Account" / "Sign In" control, the one link that switches between the two forms, and ticks a
 * required terms box only under the user's acknowledgment opt-ins. Nothing it does can put a value, a page text or a
 * Playwright message into an error.
 */

const formSchema = z.object({
  /** NONE: no password box. UNKNOWN: password boxes that are not one of the two forms. */
  mode: z.enum(["NONE", "UNKNOWN", "SIGN_IN", "CREATE"]),
  emails: z.number().int(),
  submits: z.number().int(),
  switches: z.number().int(),
  /** Social-first walls: exact "Sign in with email" controls, which reveal the form. */
  emailSignIn: z.number().int().optional(),
  /** Controls worded exactly as "resend account verification" (domain/verification-mail.ts). */
  resends: z.number().int().optional(),
  /** The form posts to another origin. */
  foreignAction: z.boolean(),
  /** Unticked boxes inside the form. */
  boxes: z.array(z.object({ id: z.number().int(), label: z.string().max(MAPPING_LABEL_MAX), required: z.boolean() })).max(10),
  /** What the page says, as flags only: its text never leaves the browser. */
  error: z.boolean(),
  exists: z.boolean(),
  verify: z.boolean(),
  captcha: z.boolean(),
});
export type AuthForm = z.infer<typeof formSchema>;

/** Self-contained: it runs inside the page and changes nothing but `data-applyos-auth` markers. */
export function inspectAuthForm(resendWords?: string): unknown {
  const all = (sel: string, root: ParentNode = document): HTMLElement[] => Array.from(root.querySelectorAll<HTMLElement>(sel));
  const clean = (s: string | null | undefined): string => (s || "").replace(/\s+/g, " ").trim();
  const attr = (el: Element, n: string): string => el.getAttribute(n) || "";
  for (const old of all("[data-applyos-auth]")) old.removeAttribute("data-applyos-auth");

  const shown = (el: Element): boolean => {
    for (let e: Element | null = el; e; e = e.parentElement) {
      const st = window.getComputedStyle(e);
      if (st.display === "none" || st.visibility === "hidden" || e.hasAttribute("hidden")) return false;
    }
    const r = el.getBoundingClientRect();
    return el.getClientRects().length > 0 && r.right + window.scrollX > 0 && r.bottom + window.scrollY > 0;
  };
  const inChrome = (el: Element): boolean =>
    el.closest('nav, header, footer, [role="navigation"]') !== null || /^utilityButton/.test(attr(el, "data-automation-id"));
  const usable = (el: Element): boolean =>
    shown(el) && !inChrome(el) && !el.closest('[aria-hidden="true"]') && !(el as HTMLInputElement).disabled;
  const nameOf = (el: Element): string => clean(attr(el, "aria-label") || (el.tagName === "INPUT" ? (el as HTMLInputElement).value : el.textContent)).toLowerCase();
  const controls = (root: ParentNode, label: string): HTMLElement[] =>
    all('button, input[type="submit"], input[type="button"], [role="button"], a', root).filter((el) => usable(el) && nameOf(el) === label);

  const captcha =
    document.querySelector('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"], iframe[src*="challenges.cloudflare"], .g-recaptcha, .h-captcha, .cf-turnstile, [data-applyos-captcha]') !== null;
  const alerts = all('[role="alert"], [data-automation-id="errorMessage"], [data-automation-id="inputAlert"]').filter(shown).map((el) => clean(el.textContent)).join(" ");
  // Only these exact words, and never a link that leaves this site.
  const resendRe = new RegExp(resendWords || "(?!)");
  const resends = all('button, [role="button"], a', document).filter((el) => {
    if (!usable(el) || !resendRe.test(nameOf(el))) return false;
    const href = el.getAttribute("href");
    return !href || new URL(href, location.href).origin === location.origin;
  });
  if (resends.length === 1) resends[0]?.setAttribute("data-applyos-auth", "resend");
  const flags = {
    resends: resends.length,
    error: alerts.length > 0,
    exists: /already (exists|in use|registered)|account .{0,40}exists/i.test(alerts),
    verify: /verify your (email|account)|not (yet )?(been )?verified|verification (email|link) (has been |was )?sent/i.test(clean(document.body.innerText)),
    captcha,
  };
  const empty = { emails: 0, submits: 0, switches: 0, foreignAction: false, boxes: [], ...flags };

  const passwords = all('input[type="password"]').filter(usable);
  if (passwords.length === 0) {
    // Only this exact wording: never Google, LinkedIn or another social button.
    const reveal = controls(document, "sign in with email");
    if (reveal.length === 1) reveal[0]?.setAttribute("data-applyos-auth", "email-signin");
    return { mode: "NONE", ...empty, emailSignIn: reveal.length };
  }
  if (passwords.length > 2) return { mode: "UNKNOWN", ...empty };
  const mode = passwords.length === 2 ? "CREATE" : "SIGN_IN";
  const label = mode === "CREATE" ? "create account" : "sign in";

  const isEmail = (el: HTMLElement): boolean => {
    const type = (attr(el, "type") || "text").toLowerCase();
    if (type !== "text" && type !== "email") return false;
    // Workday's honeypot.
    if (attr(el, "data-automation-id") === "beecatcher") return false;
    const hint = `${attr(el, "name")} ${el.id} ${attr(el, "data-automation-id")} ${attr(el, "autocomplete")}`;
    const labels = Array.from((el as HTMLInputElement).labels || []).map((l) => clean(l.textContent)).join(" ");
    return type === "email" || /e-?mail|username/i.test(`${hint} ${labels} ${attr(el, "aria-label")}`);
  };

  /** The smallest block holding the password boxes, an email box and the button. */
  let box: Element | null = passwords[0]?.parentElement ?? null;
  while (box && box !== document.body) {
    const b: Element = box;
    if (passwords.every((p) => b.contains(p)) && controls(b, label).length > 0 && all("input", b).some((i) => usable(i) && isEmail(i))) break;
    box = box.parentElement;
  }
  if (!box) return { mode: "UNKNOWN", ...empty };
  const root: Element = box === document.body ? document.body : box;

  const emails = all("input", root).filter((i) => usable(i) && isEmail(i));
  const submits = controls(root, label);
  const switches = controls(document, mode === "CREATE" ? "sign in" : "create account").filter((el) => !submits.includes(el));
  const [first, second] = passwords;
  if (emails.length === 1) emails[0]?.setAttribute("data-applyos-auth", "email");
  first?.setAttribute("data-applyos-auth", "password");
  second?.setAttribute("data-applyos-auth", "confirm");
  if (submits.length === 1) submits[0]?.setAttribute("data-applyos-auth", "submit");
  if (switches.length === 1) switches[0]?.setAttribute("data-applyos-auth", "switch");

  const boxes = all('input[type="checkbox"]', root)
    .filter((el) => {
      const input = el as HTMLInputElement;
      return !input.disabled && !input.checked && (shown(el) || Array.from(input.labels || []).some(shown));
    })
    .slice(0, 10)
    .map((el, id) => {
      el.setAttribute("data-applyos-auth", `box-${id}`);
      const text =
        Array.from((el as HTMLInputElement).labels || []).map((l) => clean(l.textContent)).join(" ") ||
        attr(el, "aria-label") || clean(attr(el, "aria-labelledby").split(/\s+/).map((i) => document.getElementById(i)?.textContent || "").join(" ")) ||
        clean(el.parentElement?.parentElement?.textContent);
      const whole = clean(text).slice(0, 2000); // MAPPING_LABEL_MAX
      const required = el.hasAttribute("required") || attr(el, "aria-required") === "true" || /\*|terms|agree|consent|privacy|acknowledg|i have read/i.test(whole);
      return { id, label: whole, required };
    });

  const form = passwords[0]?.closest("form");
  const action = form?.getAttribute("action");
  const foreignAction = Boolean(action) && new URL(action ?? "", location.href).origin !== location.origin;
  return { mode, emails: emails.length, submits: submits.length, switches: switches.length, foreignAction, boxes, ...flags };
}

/**
 * Read-only: does this page show a signed-in candidate (user menu, Sign Out, Candidate Home)? Self-contained: it runs
 * inside the page and changes nothing. Menu entries count while closed; a visible "Sign In" always means no.
 */
export function inspectWorkdaySession(): unknown {
  const all = (sel: string): HTMLElement[] => Array.from(document.querySelectorAll<HTMLElement>(sel));
  const clean = (s: string | null | undefined): string => (s || "").replace(/\s+/g, " ").trim();
  const shown = (el: Element): boolean => el.getClientRects().length > 0 && window.getComputedStyle(el).visibility !== "hidden";
  if (all('input[type="password"]').some(shown) || all('[data-automation-id="utilityButtonSignIn"]').some(shown)) return false;
  if (document.querySelector('[data-automation-id="utilityButtonSignOut"], [data-automation-id="signOutButton"], [data-automation-id="utilityButtonAccountTasks"]')) return true;
  if (all('button, a, [role="button"], [role="menuitem"]').some((el) => shown(el) && /^sign out$/i.test(clean(el.textContent)))) return true;
  // The header's account button carries the candidate's email address.
  if (all('header button, [data-automation-id^="utilityButton"]').some((el) => shown(el) && /^\S+@\S+\.\S+$/.test(clean(el.textContent)))) return true;
  return all("h1, h2, h3").some((el) => shown(el) && /candidate home ?page/i.test(clean(el.textContent)));
}

export async function isSignedInToWorkday(page: PageLike): Promise<boolean> {
  try {
    return await steadyRead(page, async () => {
      await page.evaluate(installNameShim, undefined);
      return (await page.evaluate(inspectWorkdaySession, undefined)) === true;
    });
  } catch {
    // A page in mid-navigation says nothing: not signed in as far as we know.
    return false;
  }
}

/** Read-only: the create-account form is still in front of us, so no account was made. */
export async function isCreateAccountFormShowing(page: PageLike): Promise<boolean> {
  try {
    return await steadyRead(page, async () => {
      await page.evaluate(installNameShim, undefined);
      return formSchema.parse(await page.evaluate(inspectAuthForm, undefined)).mode === "CREATE";
    });
  } catch {
    // Mid-navigation: unknown, so carry on as before.
    return false;
  }
}

const marked = (name: string): string => `[data-applyos-auth="${name}"]`;

/** Terms boxes the user's opt-ins cover. Anything that names something riskier stays theirs. */
export function mayAcceptTerms(label: string, settings: AckSettings): boolean {
  const categories = ackCategories({ label });
  // A demographic-survey consent is for application forms only, never for an account.
  if (categories.includes("DEMOGRAPHIC_CONSENT")) return false;
  if (categories.length > 0) return ackAllowed(label, categories, settings);
  // "Terms and conditions" alone is no category of its own: it goes with the general acknowledgment switch.
  return (
    settings.autoAcknowledge === true &&
    label.length < 390 &&
    /\b(terms( and| &) conditions|terms of (use|service)|privacy (notice|policy|statement))\b/i.test(label) &&
    !/arbitrat|compet|solicit|background|marketing|newsletter|\bsms\b|text message|credit|disclosure agreement|indemn|convict|salary|compensation/i.test(label)
  );
}

export interface WorkdayPage {
  page: PageLike;
  /** The account's tenant: every action requires the page to be on exactly this https host. */
  tenantHost: string;
  signal: AbortSignal;
  sleep: (ms: number) => Promise<void>;
  /** Waits for the page to settle after a click. */
  settle: () => Promise<void>;
}

class WorkdayAuthActor {
  private readonly page: PageLike;
  constructor(private readonly ctx: WorkdayPage) {
    this.page = abortablePage(ctx.page, ctx.signal);
  }

  private assertHost(): void {
    if (workdayTenantHost(this.page.url()) !== this.ctx.tenantHost) throw new ActionError("REFUSED");
  }

  /** Playwright messages can quote what was typed: nothing but a code leaves here. */
  private async guarded<T>(work: () => Promise<T>): Promise<T> {
    this.ctx.signal.throwIfAborted();
    this.assertHost();
    try {
      return await work();
    } catch (e) {
      this.ctx.signal.throwIfAborted();
      throw e instanceof ActionError ? e : new ActionError("FAILED");
    }
  }

  read(): Promise<AuthForm> {
    return this.guarded(() => steadyRead(this.page, async () => formSchema.parse(await this.page.evaluate(inspectAuthForm, RESEND_VERIFICATION_RE.source)), { signal: this.ctx.signal }));
  }

  /** The form as expected: one email box, one button, posting nowhere else. */
  private async require(mode: "SIGN_IN" | "CREATE"): Promise<AuthForm> {
    const form = await this.read();
    if (form.mode !== mode || form.emails !== 1 || form.submits !== 1 || form.foreignAction) throw new ActionError("REFUSED");
    return form;
  }

  async fill(mode: "SIGN_IN" | "CREATE", credentials: WorkdayCredentials): Promise<void> {
    await this.require(mode);
    const values: Array<[string, string]> = [["email", credentials.email], ["password", credentials.password]];
    if (mode === "CREATE") values.push(["confirm", credentials.password]);
    for (const [name, value] of values) await this.guarded(() => this.page.locator(marked(name)).fill(value));
  }

  async tick(id: number): Promise<void> {
    await this.guarded(() => this.page.locator(marked(`box-${id}`)).check());
  }

  async submit(mode: "SIGN_IN" | "CREATE"): Promise<void> {
    await this.require(mode);
    await this.guarded(() => this.page.locator(marked("submit")).click().catch(movedIsDone));
  }

  /** ONE click on the site's own "resend account verification", only when exactly one control says so. */
  async resend(): Promise<boolean> {
    const form = await this.read();
    if (form.captcha || form.resends !== 1) return false;
    await this.guarded(() => this.page.locator(marked("resend")).click().catch(movedIsDone));
    await this.ctx.settle();
    return true;
  }

  /** Social buttons first: ONE click on "Sign in with email", then wait for the form it shows. */
  private async revealEmailForm(): Promise<AuthForm> {
    let form = await this.read();
    if (form.mode !== "NONE" || form.emailSignIn !== 1) return form;
    await this.guarded(() => this.page.locator(marked("email-signin")).click().catch(movedIsDone));
    await this.ctx.settle();
    for (let i = 0; i < 10 && form.mode === "NONE"; i++) {
      await this.ctx.sleep(500);
      form = await this.read();
    }
    return form;
  }

  /** From one form to the other. False when there is not exactly one way there. */
  async switchTo(mode: "SIGN_IN" | "CREATE"): Promise<boolean> {
    let form = await this.revealEmailForm();
    if (form.mode === mode) return true;
    if (form.mode === "NONE" || form.mode === "UNKNOWN" || form.switches !== 1) return false;
    await this.guarded(() => this.page.locator(marked("switch")).click().catch(movedIsDone));
    await this.ctx.settle();
    for (let i = 0; i < 10 && form.mode !== mode; i++) {
      await this.ctx.sleep(500);
      form = await this.read();
    }
    return form.mode === mode;
  }
}

export async function resendWorkdayVerification(ctx: WorkdayPage): Promise<boolean> {
  try {
    return await new WorkdayAuthActor(ctx).resend();
  } catch (e) {
    if (e instanceof ActionError) return false;
    throw e;
  }
}

/** Null while the page cannot be read because it is navigating. Leaving the tenant still throws. */
async function readDuringLoad(actor: WorkdayAuthActor): Promise<AuthForm | null> {
  try {
    return await actor.read();
  } catch (e) {
    if (e instanceof ActionError && e.code === "FAILED") return null;
    throw e;
  }
}

const POLLS = 30;
const POLL_MS = 500;

export type SignInResult = "OK" | "FAILED" | "UNVERIFIED" | "CAPTCHA" | "UNAVAILABLE";

export async function signInToWorkday(ctx: WorkdayPage, credentials: WorkdayCredentials): Promise<SignInResult> {
  const actor = new WorkdayAuthActor(ctx);
  try {
    if ((await actor.read()).captcha) return "CAPTCHA";
    if (!(await actor.switchTo("SIGN_IN"))) return "UNAVAILABLE";
    await actor.fill("SIGN_IN", credentials);
    await actor.submit("SIGN_IN");
  } catch (e) {
    if (e instanceof ActionError) return "UNAVAILABLE";
    throw e;
  }
  // From here the button was pressed: every other outcome counts as an attempt.
  try {
    await ctx.settle();
    for (let i = 0; i < POLLS; i++) {
      const form = await readDuringLoad(actor);
      if (!form) {
        await ctx.sleep(POLL_MS);
        continue;
      }
      // Back at the social buttons is not signed in.
      if (form.mode === "NONE" && !form.emailSignIn) return form.verify ? "UNVERIFIED" : "OK";
      if (form.error) return form.verify ? "UNVERIFIED" : "FAILED";
      if (form.captcha) return "CAPTCHA";
      await ctx.sleep(POLL_MS);
    }
  } catch (e) {
    if (!(e instanceof ActionError)) throw e;
  }
  return "FAILED";
}

export type CreateResult =
  /** Pressed, and nothing says it failed: the email still has to be verified. */
  | "CREATED"
  /** Filled, but the terms box or a CAPTCHA leaves the button to the user. */
  | "TERMS"
  | "CAPTCHA"
  | "EXISTS"
  | "REJECTED"
  /** The form is not one this code knows: nothing was typed or saved. */
  | "UNAVAILABLE";

/**
 * `save` stores the new account and returns its credentials. It is called only once the create form is in front of us,
 * and BEFORE anything is typed, so a password that reaches Workday is never lost.
 */
export async function createWorkdayAccountOnPage(
  ctx: WorkdayPage,
  save: () => Promise<WorkdayCredentials | null>,
  settings: AckSettings,
): Promise<CreateResult> {
  const actor = new WorkdayAuthActor(ctx);
  try {
    if (!(await actor.switchTo("CREATE"))) return "UNAVAILABLE";
    const form = await actor.read();
    if (form.emails !== 1 || form.submits !== 1 || form.foreignAction) return "UNAVAILABLE";
  } catch (e) {
    if (e instanceof ActionError) return "UNAVAILABLE";
    throw e;
  }
  const credentials = await save();
  if (!credentials) return "UNAVAILABLE";
  try {
    await actor.fill("CREATE", credentials);
    const form = await actor.read();
    let mine = false;
    for (const box of form.boxes) {
      if (!box.required) continue;
      if (mayAcceptTerms(box.label, settings)) await actor.tick(box.id);
      else mine = true;
    }
    if (mine) return "TERMS";
    if (form.captcha) return "CAPTCHA";
    await actor.submit("CREATE");
  } catch (e) {
    if (e instanceof ActionError) return "REJECTED";
    throw e;
  }
  try {
    await ctx.settle();
    for (let i = 0; i < POLLS; i++) {
      const after = await readDuringLoad(actor);
      if (!after) {
        await ctx.sleep(POLL_MS);
        continue;
      }
      if (after.exists) return "EXISTS";
      if (after.captcha) return "CAPTCHA";
      if (after.mode === "CREATE" && after.error) return "REJECTED";
      if (after.mode !== "CREATE") return "CREATED";
      await ctx.sleep(POLL_MS);
    }
  } catch (e) {
    if (!(e instanceof ActionError)) throw e;
  }
  // Still unclear: verifying the email is the next step either way.
  return "CREATED";
}
