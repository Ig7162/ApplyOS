/**
 * Which of a page's buttons sends the application. Pure; the DOM facts come from the in-page scan in
 * worker/automation/submit-actors.ts. Exactly one ACTION or nothing: when in doubt it refuses.
 */
import { scrubLabel } from "./label-safety";

export type NoButtonWhy = "none" | "disabled" | "many";

export const NO_BUTTON_REASONS: Record<NoButtonWhy, string> = {
  none: "Couldn't find the Submit button on this page",
  disabled: "The Submit button is greyed out: the site still wants something",
  many: "Found more than one Submit button",
};

export const noButtonWhy = (reason: string): NoButtonWhy | null =>
  (Object.keys(NO_BUTTON_REASONS) as NoButtonWhy[]).find((k) => NO_BUTTON_REASONS[k] === reason) ?? null;

export interface ButtonFacts {
  selector: string;
  /** What shows: icons and visually hidden text left out. An input's value. */
  text: string;
  aria: string;
  /** All its text, visually hidden included. */
  full: string;
  /** Would submit the form it belongs to. */
  submits: boolean;
  visible: boolean;
  disabled: boolean;
  /** app: the filled application's own form. near: formless, shares a container with it. other: another form. none: unrelated or unknown. */
  scope: "app" | "near" | "other" | "none";
  /** Comes after the first filled field. */
  after: boolean;
  /** Same number = same form; 0 = no form. */
  form: number;
  /** Header / nav / footer, cookie banner or CAPTCHA widget, subscribe or search form, or a link elsewhere. */
  excluded: boolean;
  /** An <a> that goes nowhere ("#", "javascript:" or no address). */
  link?: boolean | undefined;
}

/** Lower case, one line, without the arrows and icons around it. */
const clean = (s: string): string =>
  s.toLowerCase().replace(/\u2019/g, "'").replace(/\s+/g, " ").replace(/^[^\p{L}]+|[^\p{L}]+$/gu, "");

const SEND =
  /^(submit|submit (?:(?:my|your|the|this) )?application|submit (?:&|and) apply|send (?:(?:my|your) )?application|(?:complete|finish) (?:(?:my|your|the) )?application|submit form)$/;
const APPLY = /^(apply|apply now)$/;
/** A label or hidden text that says the button does something else, whatever shows. */
const OTHER_ACTION =
  /^(submit|send)\s+(?:(?:my|your|a|an|the|this)\s+)?(resume|r\u00e9sum\u00e9|cv|file|document|feedback|question|referral|review|comment|search)\b|\beasy apply\b|^apply (with|using|via|filters?|coupon|code)\b|\b(subscribe|newsletter|job alerts?|withdraw)\b|^save\b/;

export function submitFamily(b: Pick<ButtonFacts, "text" | "aria" | "full">): "send" | "apply" | null {
  if ([b.text, b.aria, b.full].some((s) => OTHER_ACTION.test(clean(s)))) return null;
  const name = clean(b.text) || clean(b.aria);
  return SEND.test(name) ? "send" : APPLY.test(name) ? "apply" : null;
}

export type Choice =
  | { ok: true; button: ButtonFacts; family: "send" | "apply" }
  | { ok: false; why: NoButtonWhy; matches: number; disabled: number };

const RANK: Record<ButtonFacts["scope"], number> = { app: 0, near: 1, none: 2, other: 3 };

/** A link sends the application only when it says exactly this and no button could. */
const LINK_SEND = /^submit (?:(?:my|your|the|this) )?application$/;

/** `buttons` in page order. `hasApp`: one filled application form (or container) was recognised. */
export function chooseSubmit(buttons: readonly ButtonFacts[], hasApp: boolean): Choice {
  const real = buttons.some((b) => !b.link && submitFamily(b) !== null);
  const matches = buttons.flatMap((b) => {
    if (b.link && (real || !LINK_SEND.test(clean(b.text) || clean(b.aria)))) return [];
    const family = submitFamily(b);
    if (!family || b.excluded || b.scope === "other") return [];
    // "Apply" only sends where it closes a form this run filled: elsewhere it opens or scrolls to one.
    if (family === "apply" && !(hasApp && ((b.scope === "app" && (b.submits || b.after)) || (b.scope === "near" && b.after)))) return [];
    return [{ b, family }];
  });
  const off = matches.filter((m) => m.b.visible && m.b.disabled).length;
  const refuse = (why: NoButtonWhy): Choice => ({ ok: false, why, matches: matches.length, disabled: off });
  const shown = matches.filter((m) => m.b.visible);
  const best = Math.min(...shown.map((m) => RANK[m.b.scope]));
  const pool = shown.filter((m) => RANK[m.b.scope] === best);
  if (pool.length === 0) return refuse("none");
  const live = pool.filter((m) => !m.b.disabled);
  // Duplicates of one action in one form (a bar on top and one below): the last one.
  const last = live[live.length - 1];
  if (!last) return refuse("disabled");
  if (new Set(live.map((m) => m.family)).size > 1 || new Set(live.map((m) => m.b.form)).size > 1) return refuse("many");
  return { ok: true, button: last.b, family: last.family };
}

export const MAX_BUTTON_TEXTS = 8;
const BUTTON_TEXT_MAX = 40;
const LIKELY = /submit|send|apply|finish|complete|continue|next/i;

/** Button texts for the log, so a miss can be diagnosed: the likely ones first, scrubbed and short. */
export function buttonTexts(texts: readonly string[]): string[] {
  const safe = texts
    .map((t) => scrubLabel(t.replace(/[\u0000-\u001f\u007f|]+/g, " ").replace(/\S+\.(pdf|docx?|rtf|txt)\b/gi, "[file]").replace(/\s+/g, " ").trim()).slice(0, BUTTON_TEXT_MAX))
    .filter(Boolean);
  return [...new Set(safe)].sort((a, b) => Number(LIKELY.test(b)) - Number(LIKELY.test(a))).slice(0, MAX_BUTTON_TEXTS);
}
