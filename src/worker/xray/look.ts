/**
 * The look-only visit: open the posting, take only the steps allowed before anything is filled, read the first page of
 * the form once, leave. Everything goes through `lookOnly` (look-page.ts), which has no way to write.
 */
import { isSignInHost } from "@/domain/sign-in-page";
import { workdayTenantHost } from "@/domain/workday-account";
import { employmentField } from "@/domain/employment-history";
import { cleanQuestion, neverRead, type XrayCode, type XrayCoverage, type XrayQuestion } from "@/domain/xray";
import { ashbyApplicationUrl, isAshbyUrl, readAshbyFields } from "../automation/ashby-filler";
import { asksToAgree, coversTheForm } from "@/domain/ready-check";
import { classifyClick, isSubmitControl, privacyGate, type ClickContext, type ClickKind } from "../automation/generic/clicks";
import { accountSite, isAtsUrl, isForbidden, sameOrigin } from "../automation/generic/urls";
import type { GenericField, PageControl, PageScan } from "../automation/generic/scan";
import { hasForm, identifierSignIn, scan } from "../automation/generic-filler";
import { boardFromHtml, boardFromIframeSrc, embedFormUrl, ghJobId, type EmbedBoard } from "../automation/greenhouse/embed";
import { challengeShowing, isGreenhouseHost, loginWall, readFormFields } from "../automation/greenhouse-filler";
import { FIXED_LABELS, isEeoName, isLeverUrl, leverApplyUrl, readLeverFields } from "../automation/lever-filler";
import { gotoWithRetry } from "../automation/navigation";
import { isSiteBlocked } from "../automation/site-blocked";
import { tabDecision, type Tabs } from "../automation/tabs";
import type { PageLike } from "../automation/types";
import { isPageMoved, steadyRead } from "../automation/steady-read";
import type { LookStage } from "./failure";
import { lookOnly, type LookOnly } from "./look-page";

export interface LookOptions {
  signal: AbortSignal;
  /** The Greenhouse board already known for this job (company career pages). */
  boardHint?: EmbedBoard | undefined;
  sleep?: (ms: number) => Promise<void>;
  pollMs?: number;
  /** How long a page may take to show something. */
  formWaitMs?: number;
  settleMs?: number;
  /** The run browser's tabs, so an Apply that opens a new one is followed there. */
  tabs?: Tabs | undefined;
  onStage?: ((stage: LookStage) => void) | undefined;
}

export interface LookResult {
  coverage: Exclude<XrayCoverage, "remembered">;
  code: XrayCode | null;
  questions: XrayQuestion[];
}

const MAX_STEPS = 8;
/** Reads of one page that may be lost to it being replaced (client redirects) before the look gives up. */
const MAX_READS = 6;
const stopped = (code: XrayCode): LookResult => ({ coverage: "not_readable", code, questions: [] });

interface Session extends Required<Omit<LookOptions, "boardHint" | "tabs" | "onStage">>, Pick<LookOptions, "tabs" | "onStage"> {
  look: LookOnly;
  page: PageLike;
}

async function settle(s: Session): Promise<void> {
  await s.page.waitForLoadState("domcontentloaded").catch(() => {});
  await Promise.race([s.page.waitForLoadState("load").catch(() => {}), s.sleep(5_000)]);
  await Promise.race([s.page.waitForLoadState("networkidle").catch(() => {}), s.sleep(3_000)]);
  await s.sleep(s.settleMs);
  s.signal.throwIfAborted();
}

const steady = <T>(s: Session, read: () => Promise<T>): Promise<T> =>
  steadyRead(s.page, read, { attempts: MAX_READS, signal: s.signal, settle: () => settle(s) });

async function open(s: Session, url: string): Promise<void> {
  try {
    await gotoWithRetry(s.page, url, { sleep: s.sleep, signal: s.signal, attempts: 2 });
  } catch (e) {
    s.signal.throwIfAborted();
    // A redirect that took over the navigation: the page is on its way somewhere. Nowhere at all is still an error.
    if (!isPageMoved(e)) throw e;
    await settle(s);
    if (s.page.url() === "about:blank") throw e;
  }
  s.onStage?.("read");
  await settle(s);
}

/** Reads until `ready` or the time is up; returns the last reading. */
async function until<T>(s: Session, read: () => Promise<T>, ready: (value: T) => boolean): Promise<T> {
  let value = await steady(s, read);
  for (let i = 0; i < Math.ceil(s.formWaitMs / s.pollMs) && !ready(value); i++) {
    s.signal.throwIfAborted();
    await s.sleep(s.pollMs);
    value = await steady(s, read);
  }
  return value;
}

type Raw = Parameters<typeof cleanQuestion>[0];

const questionsOf = (raw: Raw[]): XrayQuestion[] => {
  const seen = new Set<string>();
  return raw.flatMap((r) => {
    const q = cleanQuestion(r);
    const key = q ? `${q.label}|${q.kind}` : "";
    if (!q || seen.has(key)) return [];
    seen.add(key);
    return [q];
  }).slice(0, 200);
};

const now = { page: 1, seen: "now" as const };

/** Ashby, Lever and Greenhouse's own pages: the adapter's enumeration. Null = no form there. */
async function adapterForm(s: Session, jobUrl: string, boardHint: EmbedBoard | undefined): Promise<LookResult | null> {
  let url = jobUrl;
  let read: () => Promise<Raw[]>;
  if (isAshbyUrl(jobUrl)) {
    url = ashbyApplicationUrl(jobUrl);
    read = async () => (await readAshbyFields(s.page, false)).filter((f) => !f.filled).map((f) => ({ ...now, label: f.label, kind: f.kind, required: f.required, ...(f.options ? { options: f.options } : {}), ...(f.help ? { help: f.help } : {}), eeo: f.eeoSection }));
  } else if (isLeverUrl(jobUrl)) {
    url = leverApplyUrl(jobUrl);
    read = async () => (await readLeverFields(s.page, false)).filter((f) => !f.filled).map((f) => ({ ...now, label: (isEeoName(f.name) ? FIXED_LABELS[f.name] : undefined) ?? f.label, kind: f.kind, required: f.required, ...(f.options ? { options: f.options } : {}), ...(f.help ? { help: f.help } : {}), eeo: isEeoName(f.name) }));
  } else if (isGreenhouseHost(jobUrl) || ghJobId(jobUrl) !== null) {
    // Job boxes are answered from the saved history at run time.
    read = async () => (await readFormFields(s.page, false)).filter((f) => !f.filled && !employmentField(f.selector)).map((f) => ({ ...now, label: f.label, kind: f.kind, required: f.required, ...(f.options ? { options: f.options } : {}), ...(f.multi ? { multi: true } : {}), ...(f.help ? { help: f.help } : {}), eeo: f.eeoSection }));
  } else {
    return null;
  }
  await open(s, url);
  const jobId = isGreenhouseHost(jobUrl) ? null : ghJobId(jobUrl);
  if (jobId !== null) {
    // A company page: find the board it embeds and go to that form. Nothing is clicked for it here.
    const frame = s.page.locator('iframe[src*="greenhouse.io/embed/job_app"]');
    const fromFrame = await steady(s, async () => ((await frame.count()) > 0 ? boardFromIframeSrc((await frame.nth(0).getAttribute("src")) ?? "") : null));
    const board = fromFrame ?? boardFromHtml(await steady(s, () => s.page.content())) ?? (boardHint && /^[a-z0-9_-]+$/i.test(boardHint.board) ? boardHint : null);
    if (!board) return null;
    await open(s, embedFormUrl(board, jobId));
  }
  const fields = await until(s, read, (f) => f.length > 0);
  if (await steady(s, () => challengeShowing(s.page))) return stopped("CAPTCHA");
  if (await steady(s, () => loginWall(s.page))) return stopped("SIGN_IN");
  return fields.length > 0 ? { coverage: "complete", code: null, questions: questionsOf(fields) } : null;
}

const NO_ENTRIES = { education: 0, experience: 0 };
const context = (url: string, form: boolean): ClickContext => ({ hasForm: form, entries: NO_ENTRIES, added: NO_ENTRIES, workday: workdayTenantHost(url) !== null });

const PRESS_ORDER: readonly ClickKind[] = ["dismiss", "cookie_reject", "apply_manually", "apply_menu", "apply", "tab"];

/** A sign-in offered in the page itself (Workday's social wall), as opposed to a header link. */
const SIGN_IN_WALL = /^(sign in|log in|create account|(sign|log) in with (email|google|linkedin|apple)|continue with (email|google|linkedin|apple))$/i;

function entryControl(scanned: PageScan, url: string, used: ReadonlySet<string>): { control: PageControl; kind: ClickKind } | null {
  for (const kind of PRESS_ORDER) {
    const control = scanned.controls.find((c) => !used.has(`${url}:${c.aid}`) && !isSubmitControl(c) && classifyClick(c, context(url, false)) === kind);
    if (control) return { control, kind };
  }
  return null;
}

function genericQuestion(f: GenericField): Raw | null {
  // Saved work and school panels are answered from the history at run time; a filled box needs nobody.
  if (f.filled || f.entry) return null;
  if (f.kind === "file" && /\b(photo|image|picture|avatar|headshot)\b/i.test(`${f.label} ${f.hint ?? ""}`)) return null;
  const label = f.zone === "cover" && !/cover/i.test(f.label) ? "Cover letter" : f.zone === "resume" && !/resume|cv/i.test(f.label) ? "Resume" : f.label;
  return { ...now, label, kind: f.kind, required: f.required, ...(f.options ? { options: f.options } : {}), ...(f.multi ? { multi: true } : {}), ...(f.help ? { help: f.help } : {}), eeo: f.eeoSection === true };
}

/** Presses a way into the form, following a tab it opens. A code = stop there. */
async function enter(s: Session, control: PageControl, here: string): Promise<XrayCode | null> {
  s.tabs?.opened();
  try {
    await s.look.press(control, context(here, false));
  } catch (e) {
    s.signal.throwIfAborted();
    // The page left during the click, or the control did: what is there now is read next. A dead browser fails there.
    if (e instanceof Error && e.name === "LookOnlyError") throw e;
  }
  await settle(s);
  for (const tab of s.tabs?.opened() ?? []) {
    for (let i = 0; i < Math.ceil(s.formWaitMs / s.pollMs) && /^(about:blank)?$/.test(tab.url()); i++) await s.sleep(s.pollMs);
    const url = tab.url();
    if (/^(about:blank)?$/.test(url)) continue;
    if (neverRead(url)) return "SITE_NOT_READ";
    const decision = isSignInHost(url) ? "sign_in" : tabDecision(url, here, () => false);
    if (decision === "sign_in") return "SIGN_IN";
    if (decision !== "follow") continue;
    s.tabs?.switchTo(tab);
    await settle(s);
    break;
  }
  return null;
}

/** Waits for what a press brings: another page, a sign-in or a form. True = it came. */
async function arrival(s: Session, from: string): Promise<boolean> {
  const came = (x: PageScan) => s.page.url() !== from || x.password || hasForm(x);
  const last = await until(s, () => scan(s.page, true), came);
  if (!came(last)) return false;
  await settle(s);
  return true;
}

/** Any other site, and the fallback when an adapter finds no form. */
async function genericForm(s: Session, jobUrl: string, adapterTried: boolean): Promise<LookResult> {
  if (!adapterTried) await open(s, jobUrl);
  const used = new Set<string>();
  /** The page a press was made on and has not left yet. */
  let pressedOn: string | null = null;
  const visitedFrames = new Set<string>();
  for (let step = 0; step < MAX_STEPS; step++) {
    s.signal.throwIfAborted();
    const here = s.page.url();
    if (neverRead(here) || isForbidden(here)) return stopped("SITE_NOT_READ");
    const site = accountSite(here);
    if (site && site !== "Workday") return stopped("SIGN_IN");
    const scanned = await until(
      s,
      () => scan(s.page, true),
      (x) => !x.busy && (hasForm(x) || identifierSignIn(x, s.page.url()) || x.password || x.captcha || privacyGate(x.controls) !== null || x.iframes.length > 0 || entryControl(x, here, used) !== null || x.controls.some(isSubmitControl)),
    );
    if (scanned.captcha && scanned.fields.length === 0) return stopped("CAPTCHA");
    // Before any "is this a form": the account name and "remember me" would pass for one.
    if (scanned.password || identifierSignIn(scanned, s.page.url()) || isSignInHost(s.page.url())) return stopped("SIGN_IN");
    // A privacy notice wants agreement before the application. A look never agrees, not even under the user's switch.
    if (privacyGate(scanned.controls)) return stopped("PRIVACY_NOTICE");
    // The same for any other agreement lying over the form.
    if (scanned.dialog && coversTheForm(scanned.dialog) && asksToAgree(scanned.dialog)) return stopped("PRIVACY_NOTICE");
    if (hasForm(scanned)) {
      if (await steady(s, () => challengeShowing(s.page))) return stopped("CAPTCHA");
      const questions = questionsOf(scanned.fields.flatMap((f) => genericQuestion(f) ?? []));
      const more = scanned.controls.some((c) => classifyClick(c, context(here, true)) === "next");
      return { coverage: more ? "first_page" : "complete", code: null, questions };
    }
    const frame = scanned.iframes.find((src) => !visitedFrames.has(src) && /^https?:\/\//i.test(src) && (isAtsUrl(src) || (sameOrigin(src, here) && /apply|application|job/i.test(src))));
    if (frame) {
      visitedFrames.add(frame);
      await open(s, frame);
      continue;
    }
    const entry = entryControl(scanned, here, used);
    if (entry) {
      const { control, kind } = entry;
      used.add(`${here}:${control.aid}`);
      const href = control.href;
      if (href && kind !== "cookie_reject" && kind !== "dismiss") {
        if (isSignInHost(href)) return stopped("SIGN_IN");
        // Another site's link is left alone, as in a real run.
        if ((sameOrigin(href, here) || isAtsUrl(href)) && !neverRead(href)) await open(s, href);
      } else {
        const code = await enter(s, control, here);
        if (code) return stopped(code);
        pressedOn = here;
        // A menu's own "Apply Now" is the way on: its page may come late (a script, a redirect chain).
        if (kind === "apply_menu") await arrival(s, here);
      }
      continue;
    }
    if (scanned.controls.some((c) => c.region === "main" && SIGN_IN_WALL.test(c.text.trim()))) return stopped("SIGN_IN");
    // Something was pressed and nothing has come of it yet: one wait before saying there is no form.
    if (pressedOn === here) {
      pressedOn = null;
      if (await arrival(s, here)) continue;
    }
    if (await steady(s, () => isSiteBlocked(s.page, scanned.iframes)).catch(() => false)) return stopped("BLOCKED");
    return stopped("NO_FORM");
  }
  return stopped("NO_FORM");
}

export async function lookAtForm(real: PageLike, jobUrl: string, o: LookOptions): Promise<LookResult> {
  if (neverRead(jobUrl)) return stopped("SITE_NOT_READ");
  const look = lookOnly(real);
  const s: Session = {
    look,
    page: look.page,
    signal: o.signal,
    sleep: o.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms))),
    pollMs: o.pollMs ?? 500,
    formWaitMs: o.formWaitMs ?? 10_000,
    settleMs: o.settleMs ?? 1_000,
    tabs: o.tabs,
    onStage: o.onStage,
  };
  const adapter = isAshbyUrl(jobUrl) || isLeverUrl(jobUrl) || isGreenhouseHost(jobUrl) || ghJobId(jobUrl) !== null;
  if (adapter) {
    const found = await adapterForm(s, jobUrl, o.boardHint);
    if (found) return found;
    if (await isSiteBlocked(s.page).catch(() => false)) return stopped("BLOCKED");
  }
  return genericForm(s, jobUrl, adapter);
}
