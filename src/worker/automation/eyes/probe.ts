/**
 * The in-page half of Eyes. Each function runs inside the page (self-contained, after installDom) and changes nothing
 * but scroll position and `data-applyos-eye` / `data-applyos-newopt` / `data-applyos-seen` marker attributes.
 */
import type { DomWindow } from "../generic/dom";

/** What one field shows. Scrolls it into view first; `rect` is in viewport CSS pixels. */
export function observeField(arg: { selector: string; scroll: boolean }): unknown {
  const dom = (window as DomWindow).__applyosDom;
  const el = dom ? dom.first(arg.selector) : document.querySelector<HTMLElement>(arg.selector);
  const none = { found: false, pick: false, shown: "", around: "", invalid: false, red: false, error: "", covered: false, rect: { x: 0, y: 0, w: 0, h: 0 }, textarea: false };
  if (!el) return none;
  if (arg.scroll) el.scrollIntoView({ block: "center", inline: "nearest" });
  const up = (e: Element): Element | null => (dom ? dom.up(e) : e.parentElement);
  const clean = (s: string | null | undefined) => (s || "").replace(/\s+/g, " ").trim();
  const tag = el.tagName;
  const role = el.getAttribute("role") || "";
  const native = tag === "SELECT";
  const pick = native || role === "combobox" || el.hasAttribute("aria-autocomplete") || el.getAttribute("aria-haspopup") === "listbox";
  // The control's own wrapper: as far up as it is the only control in the box, and the box still looks like one control.
  let shell: Element = el;
  for (let box = up(el), i = 0; pick && box && i < 4; box = up(box), i++) {
    if (box.querySelectorAll("input:not([type=hidden]), select, textarea").length > 1 || !/select|combo|control|value|input|dropdown/i.test(box.getAttribute("class") || "")) break;
    shell = box;
  }
  // The whole field: chosen values are often drawn as pills beside the control, outside its own box.
  let field: Element = el;
  for (let box = up(el), i = 0; box && box !== document.body && box.tagName !== "FORM" && i < 6; box = up(box), i++) {
    if (box.querySelectorAll("input:not([type=hidden]), select, textarea").length > 1) break;
    field = box;
  }
  // `lists` = also read lists: a list of chosen pills is one, and in the wider text an open menu does no harm.
  const textOf = (n: Node, lists: boolean): string => {
    if (n.nodeType === 3) return n.textContent || "";
    if (n.nodeType !== 1) return "";
    const e = n as Element;
    const style = window.getComputedStyle(e);
    if (style.display === "none" || style.visibility === "hidden" || (!lists && /^(listbox|option|menu)$/.test(e.getAttribute("role") || "")) || e.tagName === "SELECT") return "";
    return Array.from(e.childNodes).map((c) => textOf(c, lists)).join(" ");
  };
  const value = (el as HTMLInputElement).value;
  const select = el as HTMLSelectElement;
  const shown = native
    ? clean(select.options[select.selectedIndex]?.textContent)
    : clean(`${textOf(shell, false)} ${typeof value === "string" ? value : ""}`);
  const target = shell.getBoundingClientRect().width >= el.getBoundingClientRect().width ? shell : el;
  const r = target.getBoundingClientRect();
  const red = (c: string) => {
    const m = /rgba?\((\d+), (\d+), (\d+)/.exec(c);
    return !!m && Number(m[1]) > 150 && Number(m[2]) < 80 && Number(m[3]) < 100;
  };
  const style = window.getComputedStyle(target);
  let error = "";
  for (let box = up(shell), i = 0; box && i < 2 && !error; box = up(box), i++) {
    if (box.querySelectorAll("input:not([type=hidden]), select, textarea").length > 1) break;
    for (const e of Array.from(box.querySelectorAll('[role="alert"], [class*="error" i], [id*="error" i]'))) {
      const at = e.getBoundingClientRect();
      const near = at.top - el.getBoundingClientRect().bottom < 60 && el.getBoundingClientRect().top - at.bottom < 60;
      if (near && at.width > 0 && at.height > 0 && window.getComputedStyle(e).visibility !== "hidden" && !e.querySelector("input, select, textarea")) error ||= clean(e.textContent).slice(0, 400);
    }
  }
  let hidden = 0;
  for (const fx of [0.2, 0.5, 0.8]) {
    const hit = document.elementFromPoint(r.x + r.width * fx, r.y + r.height / 2);
    if (!hit || hit === el || shell.contains(hit) || hit.contains(shell) || (dom && dom.host(el))) continue;
    if (hit.closest('[role="listbox"], [role="menu"], [role="option"], [class*="menu" i], [class*="dropdown" i], [class*="listbox" i], [class*="datepicker" i], [class*="calendar" i]')) hidden++;
  }
  return {
    found: r.width > 0 && r.height > 0,
    pick,
    shown: shown.slice(0, 2000),
    around: clean(textOf(field, true)).slice(0, 2000),
    invalid: el.getAttribute("aria-invalid") === "true",
    red: red(style.borderTopColor) && style.borderTopWidth !== "0px",
    error,
    covered: hidden === 3,
    rect: { x: r.x, y: r.y, w: r.width, h: r.height },
    textarea: tag === "TEXTAREA",
  };
}

/**
 * Everything in `clip` that must be painted out: filled controls, any text holding the candidate's data, anything whose
 * pixels cannot be read from the DOM (images, frames, canvases, closed components). `refuse` = send nothing at all.
 */
export function findSensitive(arg: { clip: { x: number; y: number; w: number; h: number }; terms: string[]; digits: string[] }): unknown {
  const dom = (window as DomWindow).__applyosDom;
  const every: Element[] = dom ? dom.all("*") : Array.from(document.querySelectorAll("*"));
  const rects: Array<{ x: number; y: number; w: number; h: number }> = [];
  const texts: string[] = [];
  let refuse = "";
  const { clip } = arg;
  const meets = (r: DOMRect) => r.width > 0 && r.height > 0 && r.right > clip.x && r.left < clip.x + clip.w && r.bottom > clip.y && r.top < clip.y + clip.h;
  const add = (r: DOMRect) => {
    if (meets(r)) rects.push({ x: r.x, y: r.y, w: r.width, h: r.height });
  };
  const visible = (e: Element) => {
    const s = window.getComputedStyle(e);
    const r = e.getBoundingClientRect();
    return s.display !== "none" && s.visibility !== "hidden" && r.width > 2 && r.height > 2;
  };
  const sensitive = (text: string) => {
    const low = text.replace(/\s+/g, " ").toLowerCase();
    if (/[\w.+-]+@[\w-]+\.\w|\+?\d[\d\s().-]{8,}\d/.test(low)) return true;
    const only = low.replace(/\D/g, "");
    if (arg.digits.some((d) => only.includes(d))) return true;
    return arg.terms.some((t) => {
      for (let at = low.indexOf(t); at >= 0; at = low.indexOf(t, at + 1)) {
        if (!/[\p{L}\p{N}]/u.test(low[at - 1] ?? " ") && !/[\p{L}\p{N}]/u.test(low[at + t.length] ?? " ")) return true;
      }
      return false;
    });
  };
  // The flattened walk leaves drawings out.
  for (const svg of Array.from(document.querySelectorAll("svg"))) {
    const r = svg.getBoundingClientRect();
    if (r.width > 48 || svg.querySelector("text")) add(r);
  }
  for (const e of every) {
    const tag = e.tagName;
    const cls = `${e.id} ${typeof e.className === "string" ? e.className : ""}`;
    // A challenge anywhere on the page, or a box a secret goes in, rules the page out.
    if (tag === "INPUT" && (e as HTMLInputElement).type === "password" && visible(e)) refuse ||= "PASSWORD";
    if (tag === "INPUT" && e.getAttribute("autocomplete") === "one-time-code" && visible(e)) refuse ||= "CODE";
    if (/g-recaptcha|h-captcha|cf-turnstile|arkose|funcaptcha/i.test(cls) && !/badge|response/i.test(cls) && visible(e) && e.getBoundingClientRect().width > 100) refuse ||= "CAPTCHA";
    if (tag === "IFRAME") {
      const src = `${e.getAttribute("src") || ""} ${e.getAttribute("title") || ""}`;
      const r = e.getBoundingClientRect();
      // The invisible reCAPTCHA badge in a corner is not a challenge.
      if (/captcha|challenges\.cloudflare|arkoselabs|datadome|perimeterx/i.test(src) && visible(e) && r.width > 100 && r.height > 60 && !e.closest(".grecaptcha-badge")) refuse ||= "CAPTCHA";
    }
    if (!visible(e)) continue;
    const r = e.getBoundingClientRect();
    if (/^(IMG|PICTURE|VIDEO|CANVAS|IFRAME|OBJECT|EMBED)$/.test(tag)) add(r);
    else if (/url\(/i.test(window.getComputedStyle(e).backgroundImage) && !/^(HTML|BODY|MAIN|FORM)$/.test(tag)) add(r);
    else if (tag.includes("-") && !e.shadowRoot && e.childNodes.length === 0) add(r);
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(tag)) {
      const input = e as HTMLInputElement;
      const button = /^(button|submit|reset)$/i.test(input.type);
      const filled = input.type === "checkbox" || input.type === "radio" ? input.checked : input.type === "file" || (!button && input.value !== "");
      // A tick is drawn by the box or its label.
      if (filled || sensitive(input.getAttribute("placeholder") || "")) {
        add(r);
        for (const label of input.type === "checkbox" || input.type === "radio" ? Array.from(input.labels || []) : []) add(label.getBoundingClientRect());
      }
    }
    if ((e as HTMLElement).isContentEditable && (e.textContent || "").trim()) add(r);
    // What a drawn control shows as chosen: whatever it says.
    if (/single-?value|multi-?value|selected-?value|chip|token|pill|file-?name|attachment|(^|[\s_-])(selected|checked)([\s_-]|$)/i.test(cls) && (e.textContent || "").trim()) add(r);
    if (["aria-checked", "aria-pressed", "aria-selected"].some((n) => e.getAttribute(n) === "true")) add(r);
    const own = [...Array.from(e.childNodes), ...Array.from(e.shadowRoot?.childNodes ?? [])].filter((n) => n.nodeType === 3).map((n) => n.textContent || "").join(" ").trim();
    if (own && meets(r)) texts.push(own);
    // A value split over several elements: the whole of a short line is tested too.
    const whole = e.children.length > 0 && e.children.length <= 6 && r.height <= 64 ? (e.textContent || "").trim() : "";
    if ((own && sensitive(own)) || (whole && whole.length <= 200 && sensitive(whole)) || (own && /\.(pdf|docx?)\b/i.test(own))) add(r);
  }
  return { rects, text: texts.join(" ").slice(0, 8000), refuse, width: window.innerWidth, height: window.innerHeight };
}

/** Tags the clickable-looking things in `clip` (all of the viewport when null) and describes them. */
export function listMarks(arg: { clip: { x: number; y: number; w: number; h: number } | null; max: number }): unknown {
  const dom = (window as DomWindow).__applyosDom;
  const every: HTMLElement[] = dom ? dom.all("*") : Array.from(document.querySelectorAll<HTMLElement>("*"));
  for (const e of every) e.removeAttribute("data-applyos-eye");
  const clip = arg.clip ?? { x: 0, y: 0, w: window.innerWidth, h: window.innerHeight };
  const clean = (s: string | null | undefined) => (s || "").replace(/\s+/g, " ").trim();
  const out: unknown[] = [];
  const taken: Element[] = [];
  for (const e of every) {
    if (out.length >= arg.max) break;
    const r = e.getBoundingClientRect();
    const style = window.getComputedStyle(e);
    if (r.width < 12 || r.height < 12 || r.width > 900 || r.height > 200 || style.visibility === "hidden" || style.display === "none" || style.opacity === "0") continue;
    if (r.x < clip.x || r.y < clip.y || r.right > clip.x + clip.w || r.bottom > clip.y + clip.h) continue;
    const tag = e.tagName;
    const role = e.getAttribute("role") || "";
    const parent = e.parentElement;
    const pointer = style.cursor === "pointer" && (!parent || window.getComputedStyle(parent).cursor !== "pointer");
    const known = /^(INPUT|TEXTAREA|SELECT|BUTTON|A)$/.test(tag) || /^(button|combobox|link|tab|listbox)$/.test(role) || e.isContentEditable;
    if (!(known || pointer || e.hasAttribute("onclick") || e.hasAttribute("tabindex"))) continue;
    if (tag === "INPUT" && (e as HTMLInputElement).type === "hidden") continue;
    if (tag === "LABEL" || taken.some((t) => t.contains(e))) continue;
    taken.push(e);
    const n = out.length + 1;
    e.setAttribute("data-applyos-eye", String(n));
    const type = (tag === "BUTTON" || tag === "INPUT") && (e as HTMLButtonElement).type === "submit" && (e as HTMLButtonElement).form ? "submit" : "button";
    out.push({
      n,
      tag: tag.toLowerCase(),
      /** Already on the reader's list of buttons and links: nothing new to learn about it. */
      classified: tag === "BUTTON" || tag === "A" || (tag === "INPUT" && /^(button|submit)$/i.test((e as HTMLInputElement).type)) || /^(button|link|tab)$/.test(role),
      text: clean(tag === "INPUT" ? (e as HTMLInputElement).value : e.textContent).slice(0, 200),
      type,
      inForm: e.closest("form")?.querySelector("input:not([type=hidden]), select, textarea") != null,
      region: e.closest("nav, header, footer") ? "chrome" : "main",
      disabled: (e as HTMLButtonElement).disabled === true || e.getAttribute("aria-disabled") === "true",
      link: e.closest("a") !== null,
      rect: { x: r.x, y: r.y, w: r.width, h: r.height },
    });
  }
  return out;
}

/** Dropdowns the field reader did not see: a box that only says "Select ..." with its own question above it. */
export function findUnreadDropdowns(arg: { max: number }): unknown {
  const dom = (window as DomWindow).__applyosDom;
  const every: HTMLElement[] = dom ? dom.all("div, span, p") : Array.from(document.querySelectorAll<HTMLElement>("div, span, p"));
  const clean = (s: string | null | undefined) => (s || "").replace(/\s+/g, " ").trim();
  const out: Array<{ selector: string; label: string; required: boolean }> = [];
  const taken = new Set<Element>();
  for (const old of dom ? dom.all("[data-applyos-unread]") : Array.from(document.querySelectorAll("[data-applyos-unread]"))) old.removeAttribute("data-applyos-unread");
  for (const e of every) {
    if (out.length >= arg.max) break;
    const text = clean(e.textContent);
    if (!/^(please )?(select|choose)( one| an option| an answer)?\s*(\.\.\.|…)?$/i.test(text) || e.querySelector("input, select, textarea, button")) continue;
    let box: HTMLElement = e;
    while (box.parentElement && clean(box.parentElement.textContent) === text) box = box.parentElement;
    if (taken.has(box)) continue;
    taken.add(box);
    const r = box.getBoundingClientRect();
    const style = window.getComputedStyle(box);
    if (r.width < 40 || r.height < 14 || style.visibility === "hidden" || window.getComputedStyle(e).cursor !== "pointer") continue;
    if (box.closest('[role="combobox"], [role="listbox"], label, button, a, nav, header, footer')) continue;
    const holder = box.parentElement;
    if (!holder || holder.querySelector('input:not([type=hidden]), select, textarea, [role="combobox"]')) continue;
    // Only what stands before the box and is drawn: not its own (closed) list.
    const above = Array.from(holder.children).slice(0, Array.from(holder.children).indexOf(box)).filter((c) => c.getClientRects().length > 0);
    const asked = clean(above.map((c) => c.textContent).join(" "));
    if (asked.length < 3 || asked.length > 300) continue;
    box.setAttribute("data-applyos-unread", String(out.length + 1));
    out.push({ selector: `[data-applyos-unread="${out.length + 1}"]`, label: asked.replace(/\s*\*$/, ""), required: /\*|\(required\)/i.test(asked) });
  }
  return out;
}
