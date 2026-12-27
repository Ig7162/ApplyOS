/**
 * The picture of a proven form (domain/proof.ts): one full-page JPEG, so the user can see it. Personal data: stored like
 * the field crops, never logged, never sent to the AI. Never taken while a password, one-time code, ID-number or birth
 * date box, or a CAPTCHA challenge is showing. Self-identification questions and answers are painted over ON THE IMAGE
 * (the page is never changed); where that cannot be done reliably there is no picture. A failure never affects the proof.
 *
 * The page is photographed one screenful at a time, scrolling between: a full-page screenshot over CDP resizes a headed
 * browser (the scrollbar goes, the layout moves and stays moved), so boxes measured before it are in the wrong places.
 * Each screenful is measured just before and after, under the layout it was taken with, then the scroll is put back.
 *
 * A form under a long job description starts the picture just above its first field.
 */
import type { Bitmap } from "@/domain/visual-check";
import { decodePng } from "./eyes/png";
import { installDom, type DomWindow } from "./generic/dom";
import { encodeJpeg } from "./jpeg";
import { installNameShim } from "./greenhouse-filler";
import type { PageLike } from "./types";

export const PROOF_PICTURE_MAX_BYTES = 1_500 * 1024;
/** The stored picture; a bigger page is scaled down to fit. */
const MAX_PIXELS = 12_000_000;
const MAX_SHOT_PIXELS = 24_000_000;
const MAX_PAGE_HEIGHT = 40_000;
const TOLERANCE_PX = 2;
const SETTLE_MS = 400;
const TIMEOUT_MS = 25_000;
/** A first field lower than this has a description above it, which the picture leaves out. */
const CROP_BELOW_PX = 400;
/** Kept above the first field: its section's heading. */
const CROP_MARGIN_PX = 48;

/** Why there is or is not a picture. A code only, safe to log. */
export type ProofPictureOutcome =
  | "TAKEN" | "PASSWORD" | "CODE" | "ID_OR_BIRTH_DATE" | "COVER_MISSING" | "CAPTCHA" | "MOVED" | "TOO_BIG" | "TOO_HEAVY" | "TIMEOUT" | "ERROR";
export interface ProofPicture {
  outcome: ProofPictureOutcome;
  picture: Buffer | null;
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * In-page, read-only, self-contained (after installDom). Page coordinates. `refuse` = take no picture at all; `top` is
 * where the first form field's question starts.
 */
export function proofAreas(arg: { cover: string[] }): { refuse: string; rects: Rect[]; width: number; height: number; top: number | null } {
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

  /** A styled select keeps its value beside the input the selector names: the whole widget is covered. */
  const widgetOf = (el: Element) => el.closest('[class*="select__container"], [class*="select-shell"], [class*="Select-container"]');
  const shown = (e: Element) => e !== document.body && e.tagName !== "FORM" && e.tagName !== "MAIN" && visible(e);
  const find = (selector: string): Element | null => {
    try {
      return dom ? dom.first(selector) : document.querySelector(selector);
    } catch {
      return null;
    }
  };
  /** The visible box of a field to cover: its own, else its container's, else the one its label sits in. Null = unsure. */
  const coverBox = (selector: string): Element | null => {
    let el = find(selector);
    const id = /^#([\w-]+)$/.exec(selector)?.[1] ?? /^\[id="([^"]+)"\]$/.exec(selector)?.[1];
    // A replaced input is found again by the label that names it.
    if (!el && id) el = every.find((e) => (e.tagName === "LABEL" && e.getAttribute("for") === id) || e.id === `${id}-label`) ?? null;
    if (!el) return null;
    const widget = widgetOf(el);
    if (widget && shown(widget)) return questionOf(widget);
    let box: Element | null = el;
    if (el.tagName === "LABEL" || el.id === `${id}-label` || !visible(el)) {
      // Up to the first visible box that holds something to answer in.
      for (box = up(el); box && !(shown(box) && within(box).some(visible)); box = up(box));
      if (box && !shown(box)) box = null;
    }
    if (!box) return null;
    const question = questionOf(box);
    return shown(question) ? question : null;
  };

  let top: number | null = null;
  /** A page header's or footer's own boxes (search, language, newsletter) are not the form. */
  const chrome = (e: Element) => {
    for (let at: Element | null = e; at; at = up(at)) if (/^(HEADER|NAV|FOOTER)$/.test(at.tagName) || at.getAttribute("role") === "search") return true;
    return false;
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
    if (visible(el) && input.type !== "search" && !chrome(el)) {
      const starts = [questionOf(el), ...Array.from(input.labels || [])].filter(visible).map((e) => e.getBoundingClientRect().top + window.scrollY);
      for (const y of starts) if (top === null || y < top) top = y;
    }
    if (!hidden && SECRET.test(text)) refuse ||= "ID_OR_BIRTH_DATE";
    if (EEO.test(text)) add(questionOf(el));
  }
  for (const selector of arg.cover) {
    const box = coverBox(selector);
    // A self-identification field that cannot be found cannot be covered.
    if (!box) refuse ||= "COVER_MISSING";
    else add(box);
  }
  /** A challenge kept ready off the page or fully see-through is not showing. */
  const seen = (e: Element) => {
    const r = e.getBoundingClientRect();
    if (r.bottom + window.scrollY <= 0 || r.right + window.scrollX <= 0) return false;
    for (let at: Element | null = e; at; at = up(at)) if (window.getComputedStyle(at).opacity === "0") return false;
    return true;
  };
  const headings: Element[] = [];
  for (const e of every) {
    const tag = e.tagName;
    const cls = `${e.id} ${typeof e.className === "string" ? e.className : ""}`;
    const r = e.getBoundingClientRect();
    if (/g-recaptcha|h-captcha|cf-turnstile|arkose|funcaptcha/i.test(cls) && !/badge|response/i.test(cls) && visible(e) && r.width > 100 && e.getAttribute("data-size") !== "invisible" && seen(e)) refuse ||= "CAPTCHA";
    if (tag === "IFRAME" && /captcha|challenges\.cloudflare|arkoselabs|datadome|perimeterx/i.test(`${e.getAttribute("src") || ""} ${e.getAttribute("title") || ""}`) && visible(e) && r.width > 100 && r.height > 60 && !e.closest(".grecaptcha-badge") && !/[?&]size=invisible/.test(e.getAttribute("src") || "") && seen(e)) refuse ||= "CAPTCHA";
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
  return { refuse, rects, width, height, top };
}

/** In-page: scrolls, waits for the page to paint, and says where it is. Nothing on the page is changed. */
export async function scrollForShot(arg: { x: number; y: number } | null): Promise<{ x: number; y: number; vw: number; vh: number; width: number; height: number }> {
  if (arg) {
    window.scrollTo({ left: arg.x, top: arg.y, behavior: "instant" });
    await new Promise<void>((done) => {
      const late = setTimeout(done, 250);
      requestAnimationFrame(() => requestAnimationFrame(() => (clearTimeout(late), done())));
    });
  }
  const root = document.documentElement;
  return { x: window.scrollX, y: window.scrollY, vw: window.innerWidth, vh: window.innerHeight, width: root.clientWidth, height: root.scrollHeight };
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

/**
 * Copies rows [from, to) of the page (CSS pixels) from a painted screenshot, taken at `scrollY` with `dpr` image pixels
 * per CSS pixel, into the picture, `scale` picture pixels per CSS pixel, whose first row is page row `crop`. Each target
 * pixel averages its source pixels.
 */
function copyRows(out: Bitmap, shot: Bitmap, at: { scrollY: number; dpr: number; scale: number; crop: number; from: number; to: number }): void {
  const step = at.dpr / at.scale;
  const top = Math.floor((at.from - at.crop) * at.scale);
  const end = Math.min(out.height, Math.floor((at.to - at.crop) * at.scale));
  for (let y = top; y < end; y++) {
    // Rounding can ask for a row just past the screenshot: its last row, painted like the rest, stands in.
    const sy = Math.min(shot.height - 1, Math.max(0, (at.crop + y / at.scale - at.scrollY) * at.dpr));
    const y1 = Math.min(shot.height, Math.max(Math.floor(sy) + 1, Math.floor(sy + step)));
    for (let x = 0; x < out.width; x++) {
      const sx = x * step;
      const x1 = Math.min(shot.width, Math.max(Math.floor(sx) + 1, Math.floor(sx + step)));
      let r = 0, g = 0, b = 0, n = 0;
      for (let v = Math.floor(sy); v < y1; v++) {
        for (let u = Math.floor(sx); u < x1; u++) {
          const i = (v * shot.width + u) * 4;
          r += shot.data[i]!;
          g += shot.data[i + 1]!;
          b += shot.data[i + 2]!;
          n++;
        }
      }
      if (n > 0) out.data.set([r / n, g / n, b / n, 255], (y * out.width + x) * 4);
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

type Areas = ReturnType<typeof proofAreas>;
type View = Awaited<ReturnType<typeof scrollForShot>>;

/** The boxes in the screenful at `view`, in a stable order. */
const onScreen = (rects: readonly Rect[], view: View): Rect[] =>
  rects
    .filter((r) => r.y < view.y + view.vh && r.y + r.h > view.y && r.x < view.x + view.vw && r.x + r.w > view.x)
    .sort((a, b) => a.y - b.y || a.x - b.x || a.h - b.h || a.w - b.w);

function still(a: Areas, b: Areas, view: View): boolean {
  const near = (x: number, y: number) => Math.abs(x - y) <= TOLERANCE_PX;
  const one = onScreen(a.rects, view);
  const two = onScreen(b.rects, view);
  return near(a.width, b.width) && near(a.height, b.height) && one.length === two.length &&
    one.every((r, i) => near(r.x, two[i]!.x) && near(r.y, two[i]!.y) && near(r.w, two[i]!.w) && near(r.h, two[i]!.h));
}

class NoPicture extends Error {
  constructor(readonly outcome: ProofPictureOutcome) {
    super(outcome);
  }
}

const refused = (areas: Areas): void => {
  if (areas.refuse) throw new NoPicture(areas.refuse as ProofPictureOutcome);
};

/** Says why when a picture is not allowed or cannot be made safely. Never throws; errors are never logged in full. */
export async function captureProofPicture(page: PageLike, cover: readonly string[]): Promise<ProofPicture> {
  const none = (outcome: ProofPictureOutcome): ProofPicture => ({ outcome, picture: null });
  const shoot = page.screenshot?.bind(page);
  if (!shoot) return none("ERROR");
  let abandoned = false;
  let timer: NodeJS.Timeout | undefined;
  const measure = async (): Promise<Areas> => {
    await page.evaluate(installNameShim, undefined);
    await page.evaluate(installDom, undefined);
    return page.evaluate(proofAreas, { cover: [...cover] });
  };
  const scroll = async (to: { x: number; y: number } | null): Promise<View> => {
    if (abandoned && to) throw new NoPicture("TIMEOUT");
    await page.evaluate(installNameShim, undefined);
    return page.evaluate(scrollForShot, to);
  };

  const take = async (): Promise<Buffer> => {
    const home = await scroll(null);
    try {
      const size = await measure();
      refused(size);
      const width = Math.round(Math.min(size.width, home.width));
      if (width < 1 || size.height < 1 || home.vh < 1) throw new NoPicture("ERROR");
      if (size.height > MAX_PAGE_HEIGHT) throw new NoPicture("TOO_BIG");
      const crop = size.top !== null && size.top > CROP_BELOW_PX ? Math.floor(Math.min(size.top, size.height - 1) - CROP_MARGIN_PX) : 0;
      const tall = size.height - crop;
      const scale = Math.min(1, Math.sqrt(MAX_PIXELS / (width * tall)));
      const out: Bitmap = { width: Math.floor(width * scale), height: Math.floor(tall * scale), data: new Uint8Array(Math.floor(width * scale) * Math.floor(tall * scale) * 4) };
      for (let done = crop; done < size.height; ) {
        let slice: { shot: Bitmap; view: View; rects: Rect[] } | null = null;
        for (let attempt = 0; attempt < 2 && !slice; attempt++) {
          if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
          const view = await scroll({ x: 0, y: done });
          const before = await measure();
          refused(before);
          const png = await shoot({ type: "png", fullPage: false, caret: "initial" });
          const after = await measure();
          refused(after);
          const now = await scroll(null);
          const same = Math.abs(now.y - view.y) <= TOLERANCE_PX && Math.abs(before.height - size.height) <= TOLERANCE_PX && still(before, after, view);
          // Painted where the box was and where it is: a pixel of drift never shows an edge.
          if (same) slice = { shot: decodePng(png, MAX_SHOT_PIXELS), view, rects: [...before.rects, ...after.rects] };
        }
        if (!slice) throw new NoPicture("MOVED");
        const { shot, view, rects } = slice;
        // Image pixels per CSS pixel: the device scale factor, whatever it is.
        const dpr = shot.width / view.vw;
        // Where the viewport is not a whole number of CSS pixels, vh is rounded: the end of the page can then be a
        // fraction short, with no scroll left to reach it. That sliver is part of this (painted) screenful.
        const end = view.y + view.vh;
        const to = end >= size.height - TOLERANCE_PX ? size.height : end;
        if (Math.abs(shot.height - view.vh * dpr) > TOLERANCE_PX * dpr || view.y > done + TOLERANCE_PX || to <= done) throw new NoPicture("MOVED");
        paint(shot, rects.map((r) => ({ x: (r.x - view.x) * dpr, y: (r.y - view.y) * dpr, w: r.w * dpr, h: r.h * dpr })));
        copyRows(out, shot, { scrollY: view.y, dpr, scale, crop, from: done, to });
        done = to;
      }
      let img = out;
      for (const [quality, half] of [[70, false], [45, false], [60, true]] as const) {
        if (half) img = halve(img);
        const jpeg = encodeJpeg(img, quality);
        if (jpeg.length <= PROOF_PICTURE_MAX_BYTES) return jpeg;
      }
      throw new NoPicture("TOO_HEAVY");
    } finally {
      await page.evaluate(scrollForShot, { x: home.x, y: home.y }).catch(() => undefined);
    }
  };

  try {
    const host = new URL(page.url()).hostname;
    if (/(^|\.)(linkedin\.com|indeed\.com|lnkd\.in)$/i.test(host)) return none("ERROR");
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        abandoned = true;
        reject(new NoPicture("TIMEOUT"));
      }, TIMEOUT_MS);
    });
    return { outcome: "TAKEN", picture: await Promise.race([take(), late]) };
  } catch (e) {
    return none(e instanceof NoPicture ? e.outcome : "ERROR");
  } finally {
    clearTimeout(timer);
  }
}
