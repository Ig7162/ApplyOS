import { z } from "zod";
import { MAX_POSTING_CHARS } from "@/domain/ai-answer";
import { MIN_POSTING_CHARS } from "@/domain/job-posting";
import { boundedWait } from "./greenhouse/settle";
import { installNameShim } from "./greenhouse-filler";
import { gotoWithRetry } from "./navigation";
import type { AutomationLog, PageLike } from "./types";
import { steadyRead } from "./steady-read";

/**
 * Read-only capture of the job description for the AI step. The text is held in memory for one run: it is never logged
 * or stored (no table has a column for an application's posting text).
 */

/** Less than this is a heading or an error page, not a description. */
const MIN_CHARS = 200;

export interface DescriptionSource {
  /** Description containers, best first. */
  selectors: readonly string[];
  /** Use the whole page (minus navigation and forms) when no container is found. */
  bodyFallback: boolean;
}

export const GREENHOUSE_DESCRIPTION: readonly string[] = [".job__description", "#content", '[class*="job-description"]', '[class*="jobDescription"]'];
export const LEVER_DESCRIPTION: readonly string[] = [".section-wrapper.page-full-width", ".posting-page"];
export const ASHBY_DESCRIPTION: readonly string[] = ['[class*="_descriptionText"]', '[class*="job-posting-right-pane"]', "#overview"];

/** Runs INSIDE the page, so it is self-contained. Changes nothing. */
export function extractJobDescription(arg: { selectors: readonly string[]; bodyFallback: boolean; min: number; usable: number; max: number }): string {
  const visible = (el: Element): string => ((el as HTMLElement).innerText || "").replace(/\s+/g, " ").trim();
  const textOf = (el: Element): string => {
    let text = visible(el);
    for (const noise of Array.from(el.querySelectorAll("nav, footer, header, form, script, style, noscript"))) {
      const t = visible(noise);
      if (t) text = text.replace(t, " ");
    }
    return text.replace(/\s+/g, " ").trim();
  };
  // A container too short to be a usable posting (a blurb) does not end the search: a fuller one may follow.
  let short = "";
  for (const selector of arg.selectors) {
    const text = Array.from(document.querySelectorAll(selector)).map(textOf).join(" ").trim();
    if (text.length >= arg.usable) return text.slice(0, arg.max);
    if (text.length >= arg.min && !short) short = text;
  }
  if (arg.bodyFallback && document.body) {
    const body = textOf(document.body);
    if (body.length >= (short ? arg.usable : arg.min)) return body.slice(0, arg.max);
  }
  return short.slice(0, arg.max);
}

const descriptionSchema = z.string();

export interface CaptureOptions {
  signal: AbortSignal;
  log: AutomationLog;
  /** Log event prefix. */
  ats: "greenhouse" | "lever" | "ashby" | "generic";
}

/** The description on the page that is open now, or null. A failure never fails the run. */
export async function readJobDescription(page: PageLike, source: DescriptionSource, opts: CaptureOptions): Promise<string | null> {
  opts.signal.throwIfAborted();
  try {
    const raw = await steadyRead(page, async () => {
      await page.evaluate(installNameShim, undefined);
      return page.evaluate(extractJobDescription, { ...source, min: MIN_CHARS, usable: MIN_POSTING_CHARS, max: MAX_POSTING_CHARS });
    });
    const parsed = descriptionSchema.safeParse(raw);
    const text = parsed.success ? parsed.data.replace(/\s+/g, " ").trim().slice(0, MAX_POSTING_CHARS) : "";
    opts.log(`${opts.ats}.description`, { found: text !== "" });
    return text === "" ? null : text;
  } catch (e) {
    opts.signal.throwIfAborted();
    // The message is not logged: it can quote page content.
    opts.log(`${opts.ats}.description`, { found: false, code: e instanceof Error ? e.name : "UNKNOWN" });
    return null;
  }
}

export interface VisitOptions extends CaptureOptions {
  settleLoadMs: number;
  settleIdleMs: number;
  sleep: (ms: number) => Promise<void>;
  /** Upper bound on opening and settling the posting page, in ms: one try, no waiting for `load` to navigate. */
  capMs?: number;
}

/** Opens the posting page (a GET, nothing is touched), lets it render, and reads its description. */
export async function visitForDescription(page: PageLike, postingUrl: string, source: DescriptionSource, opts: VisitOptions): Promise<string | null> {
  const { capMs } = opts;
  const deadline = capMs === undefined ? Infinity : Date.now() + capMs;
  const within = (ms: number) => Math.max(0, Math.min(ms, deadline - Date.now()));
  try {
    if (capMs === undefined) await gotoWithRetry(page, postingUrl, { sleep: opts.sleep, signal: opts.signal, log: opts.log });
    else await page.goto(postingUrl, { waitUntil: "domcontentloaded", timeout: capMs });
    await page.waitForLoadState("domcontentloaded");
  } catch (e) {
    opts.signal.throwIfAborted();
    // The application form is a separate page: go on without a description.
    opts.log(`${opts.ats}.description`, { found: false, code: e instanceof Error ? e.name : "UNKNOWN" });
    return null;
  }
  await boundedWait(() => page.waitForLoadState("load"), within(opts.settleLoadMs));
  await boundedWait(() => page.waitForLoadState("networkidle"), within(opts.settleIdleMs));
  return readJobDescription(page, source, opts);
}
