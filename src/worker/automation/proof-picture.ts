/**
 * The picture of a proven form (domain/proof.ts): one full-page JPEG, so the user can see it. Personal data: stored like
 * the field crops, never logged, never sent to the AI. Never taken while a password, one-time code, ID-number or birth
 * date box, or a CAPTCHA challenge is showing. Self-identification questions and answers are painted over ON THE IMAGE
 * (the page is never changed); where that cannot be done reliably there is no picture. A failure never affects the proof.
 */
import type { Bitmap } from "@/domain/visual-check";
import { withTimeout } from "../abort";
import { decodePng } from "./eyes/png";
import { installDom, type DomWindow } from "./generic/dom";
import { encodeJpeg } from "./jpeg";
import { installNameShim } from "./greenhouse-filler";
import type { PageLike } from "./types";

export const PROOF_PICTURE_MAX_BYTES = 1_500 * 1024;
const MAX_PIXELS = 12_000_000;
const TIMEOUT_MS = 12_000;

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** In-page, read-only, self-contained (after installDom). Page coordinates. `refuse` = take no picture at all. */
export function proofAreas(arg: { cover: string[] }): { refuse: string; rects: Rect[]; width: number; height: number } {
  const dom = (window as DomWindow).__applyosDom;
  const every: Element[] = dom ? dom.all("*") : Array.from(document.querySelectorAll("*"));
  const up = (e: Element): Element | null => (dom ? dom.up(e) : e.parentElement);
  const rects: Rect[] = [];
  let refuse = "";
  const CONTROLS = 'input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=reset]), textarea, select, [role="combobox"], [role="radio"], [role="checkbox"], [role="listbox"], button[aria-pressed], [contenteditable="true"]';
  const clean = (s: string | null | undefined) => (s || "").replace(/\s+/g, " ").trim().toLowerCase();
  const SECRET = /social security|\bssn\b|\bsin number\b|passport|driver'?s? licen[cs]e|national id|government id|tax id|date of birth|birth ?date|\bdob\b|birthday|\bbday/;
  const EEO = /\b(gender|race|racial|ethnic\w*|hispanic|latin[oax]|veteran|disabilit\w*|sexual orientation|transgender|demographic|self[ -]?identif\w*|protected class|pronouns?|lgbtq?\w*)\b/;
  const EEO_ANSWER = /\b(male|female|man|woman|non[- ]?binary|transgender|veteran|disabilit\w*|hispanic|latin[oax]|asian|black or african|white|american indian|alaska native|native hawaiian|pacific islander|two or more races|heterosexual|straight|gay|lesbian|bisexual|queer|decline to (self[- ]?)?(identify|answer|state)|(do not|don'?t) (wish|want) to (answer|say|disclose|identify)|prefer not to (say|answer|disclose|identify))\b/;
  const EEO_HEADING = /voluntary self|self[ -]?identif|equal (employment )?opportunity|\beeoc?\b|demographic|diversity (survey|questions)/;
  const visible = (e: Element) => {
    const s = window.getComputedStyle(e);
    const r = e.getBoundingClientRect();
    return s.display !== "none" && s.visibility !== "hidden" && r.width > 2 && r.height > 2;
  };
  const add = (e: Element) => {
    const r = e.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) rects.push({ x: r.x + window.scrollX - 4, y: r.y + window.scrollY - 4, w: r.width + 8, h: r.height + 8 });
  };
  const within = (box: Element): Element[] => (dom ? dom.all(CONTROLS, box as unknown as Element) : Array.from(box.querySelectorAll(CONTROLS)));
  const names = (list: Element[]) => new Set(list.map((c) => c.getAttribute("name") || c.id || c));
  /** The box holding one question: as far up as no other question joins it. */
  const questionOf = (el: Element): Element => {
    let box = el;
    for (let parent = up(box); parent && parent !== document.body && parent.tagName !== "FORM" && parent.tagName !== "MAIN"; parent = up(box)) {
      if (names(within(parent)).size > Math.max(1, names(within(box)).size) || parent.getBoundingClientRect().height > 500) break;
      box = parent;
    }
    return box;
  };
  const describes = (el: Element): string => {
    const root = el.getRootNode() as Document | ShadowRoot;
    const byId = (ids: string) => ids.split(/\s+/).filter(Boolean).map((id) => root.getElementById(id)?.textContent || "").join(" ");
    const own = ["aria-label", "placeholder", "name", "id", "autocomplete", "data-automation-id", "title"].map((n) => el.getAttribute(n) || "").join(" ");
    const labels = Array.from((el as HTMLInputElement).labels || []).map((l) => l.textContent).join(" ");
    const legend = el.closest("fieldset")?.querySelector("legend")?.textContent || "";
    const box = questionOf(el);
    // Option lists are not the question.
    const around = Array.from(box.childNodes).map((n) => (n.nodeType === 1 && (n as Element).matches("select, ul, [role=listbox]") ? "" : n.textContent)).join(" ");
    return clean(`${own.replace(/[_\-.[\]]+/g, " ")} ${labels} ${byId(el.getAttribute("aria-labelledby") || "")} ${legend} ${around.slice(0, 600)}`);
  };

  const controls = every.filter((e) => e.matches(CONTROLS));
  for (const el of controls) {
    const input = el as HTMLInputElement;
    const hidden = !visible(el) && !["radio", "checkbox", "file"].includes(input.type);
    if (!hidden) {
      if (input.type === "password") refuse ||= "PASSWORD";
      if (el.getAttribute("autocomplete") === "one-time-code") refuse ||= "CODE";
    }
    const text = describes(el);
    if (!hidden && SECRET.test(text)) refuse ||= "ID_OR_BIRTH_DATE";
    if (EEO.test(text)) add(questionOf(el));
  }
  for (const selector of arg.cover) {
    const el = dom ? dom.first(selector) : document.querySelector(selector);
    // A self-identification field that cannot be found cannot be covered.
    if (!el) refuse ||= "COVER_MISSING";
    else add(questionOf(el));
  }
  const headings: Element[] = [];
  for (const e of every) {
    const tag = e.tagName;
    const cls = `${e.id} ${typeof e.className === "string" ? e.className : ""}`;
    const r = e.getBoundingClientRect();
    if (/g-recaptcha|h-captcha|cf-turnstile|arkose|funcaptcha/i.test(cls) && !/badge|response/i.test(cls) && visible(e) && r.width > 100) refuse ||= "CAPTCHA";
    if (tag === "IFRAME" && /captcha|challenges\.cloudflare|arkoselabs|datadome|perimeterx/i.test(`${e.getAttribute("src") || ""} ${e.getAttribute("title") || ""}`) && visible(e) && r.width > 100 && r.height > 60 && !e.closest(".grecaptcha-badge")) refuse ||= "CAPTCHA";
    if (!visible(e)) continue;
    // What cannot be read cannot be checked, so it is covered.
    if (/^(IFRAME|CANVAS|OBJECT|EMBED|VIDEO)$/.test(tag) || (tag.includes("-") && !e.shadowRoot && e.childNodes.length === 0)) add(e);
    if (/(^|[\s_-])(eeoc?|demographics?|self[-_]?id(entification)?|diversity)([\s_-]|$)/i.test(cls) && tag !== "BODY" && tag !== "HTML") add(e);
    if (/^(H[1-6]|LEGEND)$/.test(tag) || e.getAttribute("role") === "heading") headings.push(e);
    const own = clean(Array.from(e.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent).join(" "));
    if (own && own.length <= 160 && tag !== "OPTION" && EEO_ANSWER.test(own)) add(e);
    // A closed native select shows its chosen option.
    if (tag === "SELECT") {
      const select = e as HTMLSelectElement;
      if (EEO_ANSWER.test(clean(select.options[select.selectedIndex]?.textContent))) add(e);
    }
  }
  const width = document.documentElement.scrollWidth;
  const height = document.documentElement.scrollHeight;
  // Under a self-identification heading everything is covered, to the end of its section or form.
  for (const h of headings) {
    if (!EEO_HEADING.test(clean(h.textContent))) continue;
    const section = h.closest("fieldset, section") ?? h.closest("form") ?? h.parentElement;
    const top = h.getBoundingClientRect().top + window.scrollY - 4;
    const bottom = section && within(section).length > 0 ? section.getBoundingClientRect().bottom + window.scrollY + 4 : height;
    rects.push({ x: 0, y: top, w: width, h: bottom - top });
  }
  return { refuse, rects, width, height };
}

export function paint(img: Bitmap, rects: readonly Rect[]): void {
  for (const r of rects) {
    const x0 = Math.max(0, Math.floor(r.x));
    const x1 = Math.min(img.width, Math.ceil(r.x + r.w));
    for (let y = Math.max(0, Math.floor(r.y)); y < Math.min(img.height, Math.ceil(r.y + r.h)); y++) {
      for (let x = x0; x < x1; x++) img.data.set([90, 90, 96, 255], (y * img.width + x) * 4);
    }
  }
}

function halve(img: Bitmap): Bitmap {
  const width = Math.floor(img.width / 2);
  const height = Math.floor(img.height / 2);
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      for (let c = 0; c < 4; c++) {
        const at = (dy: number, dx: number) => img.data[((2 * y + dy) * img.width + 2 * x + dx) * 4 + c]!;
        data[(y * width + x) * 4 + c] = (at(0, 0) + at(0, 1) + at(1, 0) + at(1, 1)) >> 2;
      }
  return { width, height, data };
}

/** Null when a picture is not allowed or cannot be made safely. Never throws; errors are never logged in full. */
export async function captureProofPicture(page: PageLike, cover: readonly string[]): Promise<Buffer | null> {
  const shoot = page.screenshot?.bind(page);
  if (!shoot) return null;
  try {
    const host = new URL(page.url()).hostname;
    if (/(^|\.)(linkedin\.com|indeed\.com|lnkd\.in)$/i.test(host)) return null;
    return await withTimeout(
      (async () => {
        const measure = async () => {
          await page.evaluate(installNameShim, undefined);
          await page.evaluate(installDom, undefined);
          return page.evaluate(proofAreas, { cover: [...cover] });
        };
        const before = await measure();
        if (before.refuse || before.width * before.height > MAX_PIXELS || before.width < 1 || before.height < 1) return null;
        const shot = await shoot({ type: "png", fullPage: true, scale: "css", caret: "initial" });
        // The page must be the same after as before, or the boxes may be in the wrong places.
        const after = await measure();
        if (after.refuse || JSON.stringify(after) !== JSON.stringify(before)) return null;
        let img = decodePng(shot, MAX_PIXELS);
        if (Math.abs(img.width - before.width) > 2 || Math.abs(img.height - before.height) > 2) return null;
        paint(img, before.rects);
        for (const [quality, scale] of [[70, 1], [45, 1], [60, 2]] as const) {
          if (scale === 2) img = halve(img);
          const jpeg = encodeJpeg(img, quality);
          if (jpeg.length <= PROOF_PICTURE_MAX_BYTES) return jpeg;
        }
        return null;
      })(),
      TIMEOUT_MS,
      "proof picture",
    );
  } catch {
    return null;
  }
}
