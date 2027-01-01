/**
 * Using what the verification inbox found (domain/verification-mail.ts): an emailed code typed into a page that holds
 * nothing but the code, or a verification link opened in a tab of its own. Codes and links are never logged.
 */
import { isOneTimeCodeLabel } from "@/domain/label-safety";
import { buttonWords, CODE_BUTTON_RE, emailedCodePage, HUMAN_CHECK_RE, linkExpired } from "@/domain/verification-mail";
import { ActionError } from "./greenhouse/actions";
import { boundedWait } from "./greenhouse/settle";
import { installNameShim } from "./greenhouse-filler";
import { installDom, readShadowText } from "./generic/dom";
import type { GenericField, PageControl, PageScan } from "./generic/scan";
import type { Tabs } from "./tabs";
import type { PageLike } from "./types";
import { steadyRead } from "./steady-read";

const CODE_LABEL = /^(enter (the |your )?code\b|(enter )?(verification |security |validation |e-?mail )?(code|passcode)\s*\*?$)/i;
const NOT_A_CODE = /captcha|robot|human|zip|postal|country|area|promo|referr|discount|source|phone/i;
const TYPED_KINDS: ReadonlySet<string> = new Set(["text", "tel", "number", "unknown"]);

export const isCodeField = (f: Pick<GenericField, "label" | "kind">): boolean =>
  f.kind !== "file" && (isOneTimeCodeLabel(f.label) || CODE_LABEL.test(f.label)) && !NOT_A_CODE.test(f.label);

/** A code pop-up over the page is its own page: the form behind it is not part of what is asked. */
function codeFields(s: PageScan): GenericField[] {
  const inside = new Set(s.dialog?.inside);
  const own = s.fields.filter((f) => inside.has(f.aid));
  const short = own.filter((f) => f.maxLength === 1 && TYPED_KINDS.has(f.kind)).length >= 4 || (own.length === 1 && isCodeField(own[0]!));
  return short ? own : s.fields;
}

/** Four to eight single-character boxes, whatever they are called. */
export function codeBoxes(scanned: PageScan): GenericField[] | null {
  const s = { fields: codeFields(scanned) };
  const boxes = s.fields.filter((f) => f.maxLength === 1 && TYPED_KINDS.has(f.kind));
  return boxes.length >= 4 && boxes.length <= 8 && boxes.length === s.fields.filter((f) => f.kind !== "checkbox").length ? boxes : null;
}

/** Where a code goes: only on a page that asks for nothing else (an optional tick aside), so no application form. */
export function codeEntry(s: PageScan): GenericField[] | null {
  const asked = codeFields(s).filter((f) => !(f.kind === "checkbox" && !f.required));
  const boxes = codeBoxes(s);
  const fields = boxes ?? (asked.length === 1 && isCodeField(asked[0]!) && asked[0]!.maxLength !== 1 && TYPED_KINDS.has(asked[0]!.kind) ? asked : null);
  if (!fields || (boxes && asked.length !== boxes.length)) return null;
  return fields.every((f) => !f.filled) ? fields : null;
}

/** What the page shows, open shadow roots included. */
export async function visibleText(page: PageLike): Promise<string> {
  return steadyRead(page, async () => {
    await page.evaluate(installNameShim, undefined);
    await page.evaluate(installDom, undefined);
    const main = await page.evaluate(() => document.body?.innerText ?? "", undefined);
    const shadow = await page.evaluate(readShadowText, undefined);
    return [main, shadow].filter((t): t is string => typeof t === "string").join("\n");
  });
}

export interface CodeActor {
  fillText(selector: string, value: string, kind: "text"): Promise<void>;
  clearCode(selector: string): Promise<void>;
  pressCodeButton(fieldSelector: string, buttonSelector: string): Promise<void>;
}

/** The one Next / Verify / Continue / Confirm button beside the code, or nothing. */
export function codeButton(controls: readonly PageControl[]): PageControl | null {
  const hits = controls.filter((c) => c.region === "main" && c.role === "button" && c.href === null && !c.disabled && CODE_BUTTON_RE.test(buttonWords(c.text)));
  return hits.length === 1 ? hits[0]! : null;
}

/** PRESS_IT: typed, but there is no single button to press. UNAVAILABLE: nothing was typed. */
export type CodeOutcome = "ACCEPTED" | "REJECTED" | "PRESS_IT" | "UNAVAILABLE";

export async function enterCode(i: {
  page: PageLike;
  code: string;
  actor: CodeActor;
  scan: () => Promise<PageScan>;
  settle: () => Promise<void>;
  sleep: (ms: number) => Promise<void>;
  signal: AbortSignal;
  waitMs: number;
  pollMs: number;
}): Promise<CodeOutcome> {
  const before = await i.scan();
  const fields = codeEntry(before);
  // Looked at again: the page may not be the one the look started on.
  if (!fields || !emailedCodePage(await visibleText(i.page))) return "UNAVAILABLE";
  if (fields.length > 1 && fields.length !== i.code.length) return "UNAVAILABLE";
  const selectors = fields.map((f) => f.selector);
  // By what is asked, not by selector: a new page's fields are tagged from the same numbers again.
  const gone = (s: PageScan) => !s.fields.some((f) => (fields.length > 1 ? f.maxLength === 1 : isCodeField(f)));
  const clear = async () => {
    for (const selector of selectors) await i.actor.clearCode(selector).catch(() => i.signal.throwIfAborted());
  };
  try {
    if (selectors.length === 1) await i.actor.fillText(selectors[0]!, i.code, "text");
    else for (const [n, selector] of selectors.entries()) await i.actor.fillText(selector, i.code[n]!, "text");
    await i.settle();
    let now = await i.scan();
    // Some pages move on by themselves at the last character.
    if (gone(now)) return "ACCEPTED";
    const button = codeButton(now.controls);
    if (!button) return "PRESS_IT";
    await i.actor.pressCodeButton(selectors[0]!, button.selector);
    await i.settle();
    for (let n = 0; n <= Math.ceil(i.waitMs / i.pollMs); n++) {
      now = await i.scan();
      if (gone(now)) return "ACCEPTED";
      if (now.errors.length > 0) break;
      i.signal.throwIfAborted();
      await i.sleep(i.pollMs);
    }
    await clear();
    return "REJECTED";
  } catch (e) {
    i.signal.throwIfAborted();
    if (!(e instanceof ActionError)) throw e;
    await clear();
    return "UNAVAILABLE";
  }
}

/**
 * Opens the link in the run's own browser (through its proxy, never a server request), in a new tab where there are
 * tabs. False when it did not load or asks for a person; "EXPIRED" when the page says the link is no longer good.
 * Nothing on the page it opens is touched.
 */
export async function openVerificationLink(i: { page: PageLike; tabs?: Tabs | undefined; url: string; signal: AbortSignal; loadMs: number }): Promise<boolean | "EXPIRED"> {
  const look = async (tab: PageLike, response: unknown) => {
    await boundedWait(() => tab.waitForLoadState("load"), i.loadMs);
    await boundedWait(() => tab.waitForLoadState("networkidle"), i.loadMs);
    const ok = (response as { ok?: () => boolean } | null)?.ok;
    if (typeof ok === "function" && !ok.call(response)) return false;
    const text = await visibleText(tab);
    if (HUMAN_CHECK_RE.test(text)) return false;
    return linkExpired(text) ? ("EXPIRED" as const) : true;
  };
  try {
    i.signal.throwIfAborted();
    if (i.tabs?.openAside) return await i.tabs.openAside(i.url, look);
    return await look(i.page, await i.page.goto(i.url));
  } catch {
    // Playwright's message would quote the link.
    i.signal.throwIfAborted();
    return false;
  }
}
