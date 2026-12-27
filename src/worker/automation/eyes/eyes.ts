/**
 * The filler also looks at the page as a picture.
 *
 * - `before` / `check`: LOCAL only. Crops of each written field are compared with what should be there.
 * - `rescue` / `wayOn` / `orphans`: a vision model is asked which numbered mark is the control. It only ever picks a
 *   mark: the value comes from the caller, the code re-inspects the element and acts through GenericActor, and clicks
 *   still pass clicks.ts. Images are masked in memory, verified, and never stored or logged.
 *
 * Nothing here ever throws (except for an abort): unknown = behaviour as without it.
 */
import { z } from "zod";
import { reportLabelKey } from "@/domain/fill-recheck";
import { exactOptionIndex } from "@/domain/learned-answers";
import { chooseComboboxOption, isEeoLabel } from "@/domain/form-field-mapping";
import { isOneTimeCodeLabel } from "@/domain/label-safety";
import { isSignInHost } from "@/domain/sign-in-page";
import {
  drawMark, isHard, isMasked, isPrivateArea, judgeField, MASK, observationSchema, paint, parseVisionReply, pixelState, visionPrompt, within,
  type Bitmap, type KnownText, type Observation, type Rect, type VisionReply,
} from "@/domain/visual-check";
import type { AiSession } from "../../ai/session";
import { GenericActor } from "../generic/actions";
import { installDom } from "../generic/dom";
import type { PageControl } from "../generic/scan";
import { isForbidden } from "../generic/urls";
import { installNameShim } from "../greenhouse-filler";
import { isSiteBlocked } from "../site-blocked";
import type { AutomationLog, PageLike } from "../types";
import { decodePng, encodePng } from "./png";
import { findSensitive, findUnreadDropdowns, listMarks, observeField } from "./probe";
import { steadyRead } from "../steady-read";

export interface LookItem {
  key: string;
  /** The question, as it is reported. */
  label?: string | undefined;
  selector: string;
  kind: string;
  expected?: readonly string[] | undefined;
  options?: readonly string[] | undefined;
}

/** The keys of fields that do not look right. `refill` is the part of `soft` that is safe to write once more. */
export interface Looked {
  hard: Set<string>;
  soft: Set<string>;
  refill: Set<string>;
}

export interface Rescue {
  label: string;
  selector: string;
  kind: string;
  required: boolean;
  /** The answer, from the rules, saved answers or the AI step. The vision model never sees or supplies it. */
  values: readonly string[];
}

export interface Eyes {
  /** True when a vision provider can be asked. */
  readonly canHelp: boolean;
  /** Crops of fields that are still empty, to compare with later. */
  before(selectors: readonly string[]): Promise<void>;
  /** How the written fields look. `again` = the second look, at those just looked at or written once more. */
  check(items: readonly LookItem[], again?: boolean): Promise<Looked>;
  /** These stay filled, flagged for the user to check. */
  doubt(labels: readonly string[]): void;
  rescue(request: Rescue): Promise<boolean>;
  /** A clickable thing the reader did not list, which the model says goes on. The caller must still classify it. */
  wayOn(): Promise<PageControl | null>;
  orphans(): Promise<Array<{ selector: string; label: string; required: boolean }>>;
  /** The report flags this field: filled with the model's help, or it does not look right. */
  helped(label: string): boolean;
}

export interface EyesDeps {
  page: PageLike;
  signal: AbortSignal;
  log: AutomationLog;
  known: KnownText;
  /** Absent, or without `see`, = the local checks only. */
  ai?: AiSession | undefined;
  sleep?: (ms: number) => Promise<void>;
  /** A field came under `helped` after it may already have been reported. */
  flagged?: (label: string) => void;
  /** Time for the local checks of one page (half before filling, half after). */
  budgetMs?: number;
}

type Shoot = (options: { type: "png"; clip: { x: number; y: number; width: number; height: number }; timeout: number; scale: "css" }) => Promise<Buffer>;

export const MAX_TRIES_PER_FIELD = 3;
export const MAX_VISION_CALLS = 6;
const SHOT_TIMEOUT_MS = 600;
const REPLY_TOKENS = 300;

const rectSchema = z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() });
const seenSchema = observationSchema.extend({ rect: rectSchema, textarea: z.boolean() });
const sensitiveSchema = z.object({ rects: z.array(rectSchema).max(3000), text: z.string().max(8000), refuse: z.string().max(20), width: z.number(), height: z.number() });
const marksSchema = z.array(
  z.object({
    n: z.number(), tag: z.string().max(40), classified: z.boolean(), text: z.string().max(200), type: z.enum(["submit", "button"]),
    inForm: z.boolean(), region: z.enum(["main", "chrome"]), disabled: z.boolean(), link: z.boolean(), rect: rectSchema,
  }),
).max(60);
const orphanSchema = z.array(z.object({ selector: z.string().max(100), label: z.string().max(400), required: z.boolean() })).max(20);

/** The crop inside the viewport, in whole pixels; null when nothing of it is there. */
function clamp(r: Rect, width: number, height: number): Rect | null {
  const x = Math.max(0, Math.floor(r.x));
  const y = Math.max(0, Math.floor(r.y));
  const w = Math.min(width, Math.ceil(r.x + r.w)) - x;
  const h = Math.min(height, Math.ceil(r.y + r.h)) - y;
  return w >= 8 && h >= 8 ? { x, y, w, h } : null;
}

/** Unanswered calls after which a run stops asking. */
const MAX_NO_REPLY = 2;

export function createEyes(deps: EyesDeps): Eyes {
  const { page, signal, log, known, ai } = deps;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const budget = deps.budgetMs ?? 1000;
  const befores = new Map<string, { image: Bitmap | null; seen: Observation }>();
  const at = (selector: string) => `${page.url()} ${selector}`;
  /** Pages where the picture check disagreed with too much to be believed. */
  const unreliable = new Set<string>();
  const tries = new Map<string, number>();
  const helpedLabels = new Set<string>();
  const flag = (label: string) => {
    helpedLabels.add(reportLabelKey(label));
    deps.flagged?.(label);
  };
  const pagesAsked = new Set<string>();
  let calls = 0;
  let silent = 0;

  const run = async <A, R>(fn: (arg: A) => R, arg: A): Promise<R> => {
    signal.throwIfAborted();
    return steadyRead(page, async () => {
      await page.evaluate(installNameShim, undefined);
      await page.evaluate(installDom, undefined);
      return page.evaluate(fn, arg);
    }, { signal });
  };

  const shoot = async (r: Rect): Promise<Bitmap> => {
    const screenshot = page.screenshot?.bind(page) as unknown as Shoot | undefined;
    if (!screenshot) throw new Error("no screenshots");
    const image = decodePng(await screenshot({ type: "png", clip: { x: r.x, y: r.y, width: r.w, height: r.h }, timeout: SHOT_TIMEOUT_MS, scale: "css" }));
    // Masks are placed in CSS pixels: an image of any other size cannot be trusted.
    if (image.width !== Math.round(r.w) || image.height !== Math.round(r.h)) throw new Error("unexpected screenshot size");
    return image;
  };

  const viewport = async () => sensitiveSchema.parse(await run(findSensitive, { clip: { x: 0, y: 0, w: 0, h: 0 }, terms: [], digits: [] }));

  const look = async (selector: string, size: { width: number; height: number }) => {
    const seen = seenSchema.parse(await run(observeField, { selector, scroll: true }));
    const clip = seen.found ? clamp(seen.rect, size.width, size.height) : null;
    // Only a box that is wholly on screen is compared.
    const image = clip && clip.w >= seen.rect.w - 2 && clip.h >= seen.rect.h - 2 ? await shoot(clip) : null;
    return { seen, image };
  };

  /** The masked, marked image of `clip`, or null when anything about it cannot be vouched for. */
  async function picture(clip: Rect, marks: z.infer<typeof marksSchema>): Promise<Buffer | null> {
    const args = { clip, terms: known.terms, digits: known.digits };
    const found = sensitiveSchema.parse(await run(findSensitive, args));
    if (found.refuse !== "" || isPrivateArea(found.text)) return null;
    const image = await shoot(clip);
    // The page must not have moved or changed between measuring and the picture.
    const again = sensitiveSchema.parse(await run(findSensitive, args));
    if (again.refuse !== "" || JSON.stringify(again.rects) !== JSON.stringify(found.rects)) return null;
    const masked = found.rects.map((r) => within(r, clip));
    for (const r of masked) paint(image, r, MASK);
    if (!isMasked(image, masked)) return null;
    for (const mark of marks) drawMark(image, within(mark.rect, clip, 0), mark.n);
    return encodePng(image);
  }

  async function ask(goal: "field" | "way_on", question: string, png: Buffer): Promise<{ reply: VisionReply | null; provider: string }> {
    calls += 1;
    const res = await ai!.see!(visionPrompt(goal, question), png, REPLY_TOKENS, signal);
    const reply = res.ok ? parseVisionReply(res.text) : null;
    // A provider that does not answer costs seconds per field: after two, this run stops asking.
    if (!reply && ++silent === MAX_NO_REPLY) log("eyes.help_off", { code: "NO_REPLY" });
    return { reply, provider: res.provider ?? "none" };
  }

  /** Never on a challenge, a block page, a sign-in host, LinkedIn or Indeed. */
  const allowedPage = async (): Promise<boolean> => {
    const url = page.url();
    if (isForbidden(url) || isSignInHost(url)) return false;
    return !(await isSiteBlocked(page));
  };

  const canHelp = (): boolean => ai?.see !== undefined && silent < MAX_NO_REPLY;
  const report = (label: string, outcome: string, widget: string, n: number, provider: string) =>
    log("eyes.help", { label: label.replace(/\s+/g, " ").trim().slice(0, 90), outcome, widget, tries: n, provider });

  const guard = async <T>(work: () => Promise<T>, otherwise: T): Promise<T> => {
    try {
      return await work();
    } catch {
      signal.throwIfAborted();
      return otherwise;
    }
  };

  async function check(items: readonly LookItem[], again = false): Promise<Looked> {
    const hard = new Set<string>();
    const soft = new Set<string>();
    const refill = new Set<string>();
    const looked = { hard, soft, refill };
    if (items.length === 0 || !page.screenshot) return looked;
    if (!again) unreliable.delete(page.url());
    let checked = 0;
    await guard(async () => {
      const size = await viewport();
      const until = Date.now() + budget / 2;
      for (const item of items) {
        if (Date.now() > until) break;
        await guard(async () => {
          const before = befores.get(at(item.selector));
          const { seen, image } = await look(item.selector, size);
          const pickKind = seen.pick || /^(select|combobox|menu)$/.test(item.kind);
          const pixels = image && /^(text|textarea|email|tel|url|select|combobox|menu)$/.test(item.kind) ? pixelState(image, before?.image ?? undefined, pickKind, seen.textarea) : "UNKNOWN";
          const problem = judgeField({ kind: item.kind, expected: item.expected, options: item.options, now: seen, before: before?.seen, pixels });
          checked += 1;
          if (!problem) return;
          if (isHard(problem)) hard.add(item.key);
          else {
            soft.add(item.key);
            // Writing again is harmless in a plain box or a native select; re-opening a custom picker can break it.
            if (item.kind === "select" || (/^(text|textarea|email|tel|url)$/.test(item.kind) && !seen.pick)) refill.add(item.key);
          }
        }, undefined);
      }
    }, undefined);
    // Disagreeing with much of a page says more about the check than about the page.
    if (!again && checked >= 4 && soft.size * 3 > checked) unreliable.add(page.url());
    const ignored = unreliable.has(page.url());
    if (ignored) {
      soft.clear();
      refill.clear();
    }
    log("eyes.check", { checked, mismatched: hard.size + soft.size, ...(ignored ? { unreliable: true } : {}) });
    return looked;
  }

  return {
    get canHelp() {
      return canHelp();
    },
    helped: (label) => helpedLabels.has(reportLabelKey(label)),
    doubt: (labels) => labels.forEach(flag),
    check,

    before: (selectors) =>
      guard(async () => {
        if (!page.screenshot) return;
        const size = await viewport();
        const until = Date.now() + budget / 2;
        for (const selector of selectors) {
          if (Date.now() > until) break;
          await guard(async () => {
            const { seen, image } = await look(selector, size);
            if (seen.found) befores.set(at(selector), { image, seen });
          }, undefined);
        }
      }, undefined),

    rescue: (request) =>
      guard(async () => {
        const { label, selector, values } = request;
        const [value] = values;
        if (!canHelp() || !request.required || values.length !== 1 || value === undefined || value === "") return false;
        if (/^(file|radio|checkbox|checkboxes|yesno)$/.test(request.kind)) return false;
        if (isEeoLabel(label) || isOneTimeCodeLabel(label) || isPrivateArea(label) || !(await allowedPage())) return false;
        // A question that quotes the candidate's own data is not repeated to a model.
        const low = label.toLowerCase();
        if (known.terms.some((t) => t.includes("@") && low.includes(t))) return false;
        const actor = new GenericActor(page, { fieldTimeoutMs: 8000, optionWaitMs: 3000, sleep });
        let widget = "other";
        let provider = "none";
        let outcome = "NONE";
        const key = `${selector}|${label}`;
        let n = tries.get(key) ?? 0;
        while (n < MAX_TRIES_PER_FIELD && calls < MAX_VISION_CALLS && canHelp()) {
          tries.set(key, ++n);
          const size = await viewport();
          const seen = seenSchema.parse(await run(observeField, { selector, scroll: true }));
          if (!seen.found) break;
          const clip = clamp({ x: seen.rect.x - 60, y: seen.rect.y - 90, w: Math.max(seen.rect.w + 120, 480), h: seen.rect.h + 180 }, size.width, size.height);
          if (!clip) break;
          const marks = marksSchema.parse(await run(listMarks, { clip, max: 20 })).filter((m) => !m.link && !m.disabled);
          if (marks.length === 0) break;
          const png = await picture(clip, marks);
          if (!png) {
            outcome = "NOT_SENT";
            break;
          }
          const answer = await ask("field", label, png);
          provider = answer.provider;
          if (!answer.reply) {
            outcome = "NO_REPLY";
            break;
          }
          widget = answer.reply.widget ?? "other";
          const mark = marks.find((m) => m.n === answer.reply?.mark);
          if (answer.reply.action === "none" || answer.reply.action === "next_button" || !mark) break;
          const target = `[data-applyos-eye="${mark.n}"]`;
          try {
            if (answer.reply.action === "type_here") await actor.fillText(target, value, "text");
            else await actor.pickFromMarked(target, (texts) => exactOptionIndex(texts, value) ?? chooseComboboxOption(texts, value, [], "exact"));
          } catch {
            signal.throwIfAborted();
            outcome = "REFUSED_OR_FAILED";
            continue;
          }
          // The same read-back as any other fill: what the control now shows.
          const wrong = await check([{ key: selector, selector: target, kind: answer.reply.action === "type_here" ? "text" : "menu", expected: [value] }]);
          if (wrong.hard.size > 0) {
            outcome = "NOT_STUCK";
            continue;
          }
          flag(label);
          report(label, "FILLED", widget, n, provider);
          return true;
        }
        if (n > 0) report(label, outcome, widget, n, provider);
        return false;
      }, false),

    wayOn: () =>
      guard(async () => {
        if (!canHelp() || calls >= MAX_VISION_CALLS || !(await allowedPage())) return null;
        const url = page.url();
        const size = await viewport();
        const marks = marksSchema.parse(await run(listMarks, { clip: null, max: 30 })).filter((m) => !m.link && !m.disabled && m.region === "main");
        // Nothing clickable that the reader has not already judged: there is nothing to learn.
        const unread = marks.filter((m) => !m.classified && !/^(input|textarea|select)$/.test(m.tag) && m.text !== "" && m.text.length <= 60);
        const key = `${url}|${unread.map((m) => m.text).join("|")}`;
        if (unread.length === 0 || pagesAsked.has(key)) return null;
        pagesAsked.add(key);
        const top = Math.min(...marks.map((m) => m.rect.y));
        const bottom = Math.max(...marks.map((m) => m.rect.y + m.rect.h));
        const clip = clamp({ x: 0, y: top - 40, w: size.width, h: bottom - top + 80 }, size.width, size.height);
        const png = clip ? await picture(clip, marks) : null;
        if (!png) return null;
        const { reply, provider } = await ask("way_on", "", png);
        const mark = reply?.action === "next_button" ? marks.find((m) => m.n === reply.mark) : undefined;
        report("way on", mark ? "PICKED" : "NONE", reply?.widget ?? "other", 1, provider);
        if (!mark) return null;
        return {
          aid: `eye${mark.n}`, selector: `[data-applyos-eye="${mark.n}"]`, role: "button", text: mark.text, type: mark.type,
          href: null, region: "main", section: "", inForm: mark.inForm, disabled: false,
        };
      }, null),

    orphans: () => guard(async () => (canHelp() ? orphanSchema.parse(await run(findUnreadDropdowns, { max: 5 })) : []), []),
  };
}
