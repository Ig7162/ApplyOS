/**
 * The page as it is rendered, OPEN shadow roots included (closed ones cannot be read). `installDom` puts a few helpers
 * on the page's window for the in-page reads; it changes nothing on the page. Order and ancestry follow the flattened
 * tree, so slotted content sits where it shows. Self-contained: it runs inside the page. Every reader falls back to the
 * plain document where the helpers are not installed.
 */

export interface DomHelpers {
  up(el: Element): Element | null;
  children(el: Element): Element[];
  nodes(el: Node): Node[];
  contains(a: Element, b: Element): boolean;
  closest(el: Element, selector: string): Element | null;
  all(selector: string, root?: Element | Document): HTMLElement[];
  first(selector: string, root?: Element | Document): HTMLElement | null;
  /** Closed lists included: for taking our own marks off again. */
  every(selector: string): Element[];
  some(root: Element, test: (el: Element) => boolean): boolean;
  byId(from: Element, id: string): Element | null;
  host(el: Element): Element | null;
  active(): Element | null;
}

export type DomWindow = Window & { __applyosDom?: DomHelpers };

export function installDom(): void {
  const g = globalThis as { __name?: (f: unknown) => unknown };
  if (typeof g.__name !== "function") g.__name = (f: unknown) => f;
  // Unit tests run the in-page readers on a stand-in document: they then read it as a plain one.
  if (typeof window === "undefined") return;
  const w = window as DomWindow;
  if (w.__applyosDom) return;
  const host = (el: Element): Element | null => {
    const root = el.getRootNode();
    return root instanceof ShadowRoot ? root.host : null;
  };
  const up = (el: Element): Element | null => el.assignedSlot || el.parentElement || host(el);
  const nodes = (n: Node): Node[] => {
    if (n instanceof Element) {
      if (n.shadowRoot) return Array.from(n.shadowRoot.childNodes);
      if (n instanceof HTMLSlotElement) {
        const assigned = n.assignedNodes();
        if (assigned.length > 0) return assigned;
      }
    }
    return Array.from(n.childNodes);
  };
  const children = (el: Element): Element[] => nodes(el).filter((c): c is Element => c.nodeType === 1);
  /** A closed menu's options (hundreds of hosts on a country list) are not worth walking. */
  const closedList = (el: Element): boolean => {
    const kind = `${el.tagName} ${el.getAttribute("role") || ""}`;
    if (!/option|listbox|dropdown-item|menu-item|dropdown-menu|dropdown-content|\bmenu\b/i.test(kind) || el.tagName === "OPTION" || el.tagName === "SELECT") return false;
    const st = window.getComputedStyle(el);
    return st.display === "none" || st.visibility === "hidden" || (st.display !== "contents" && el.getClientRects().length === 0);
  };
  const SKIP = /^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT|SVG|svg)$/;
  /** Depth-first in rendered order; stops as soon as `visit` returns true. */
  const walk = (el: Element, visit: (e: Element) => boolean): boolean => {
    for (const c of children(el)) {
      if (SKIP.test(c.tagName)) continue;
      if (visit(c)) return true;
      if (c.tagName !== "SELECT" && !closedList(c) && walk(c, visit)) return true;
    }
    return false;
  };
  const rootOf = (root?: Element | Document): Element => (!root || root instanceof Document ? document.documentElement : root);
  const all = (selector: string, root?: Element | Document): HTMLElement[] => {
    const out: HTMLElement[] = [];
    const from = rootOf(root);
    if (from === document.documentElement && from.matches(selector)) out.push(from as HTMLElement);
    walk(from, (e) => {
      if (e.matches(selector)) out.push(e as HTMLElement);
      return false;
    });
    return out;
  };
  const first = (selector: string, root?: Element | Document): HTMLElement | null => {
    let found: HTMLElement | null = null;
    walk(rootOf(root), (e) => {
      if (!e.matches(selector)) return false;
      found = e as HTMLElement;
      return true;
    });
    return found;
  };
  const every = (selector: string, from: Document | ShadowRoot = document): Element[] => {
    const out = Array.from(from.querySelectorAll(selector));
    for (const el of Array.from(from.querySelectorAll("*"))) if (el.shadowRoot) out.push(...every(selector, el.shadowRoot));
    return out;
  };
  w.__applyosDom = {
    every: (selector) => every(selector),
    host,
    up,
    nodes,
    children,
    all,
    first,
    some: (root, test) => walk(root, test),
    contains: (a, b) => {
      for (let e: Element | null = b; e; e = up(e)) if (e === a) return true;
      return false;
    },
    closest: (el, selector) => {
      for (let e: Element | null = el; e; e = up(e)) if (e.matches(selector)) return e;
      return null;
    },
    byId: (from, id) => {
      // An id belongs to its own tree first, then to the trees around it.
      for (let e: Element | null = from; e; e = host(e)) {
        const root = e.getRootNode() as Document | ShadowRoot;
        const hit = root.getElementById ? root.getElementById(id) : null;
        if (hit) return hit;
      }
      return document.getElementById(id);
    },
    active: () => {
      let el = document.activeElement;
      while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
      return el;
    },
  };
}

/** Visible text held inside shadow roots, which page.content() does not show. Read-only. */
export function readShadowText(): string {
  const dom = (window as DomWindow).__applyosDom;
  if (!dom) return "";
  const parts: string[] = [];
  for (const el of dom.all("*")) {
    if (el.getRootNode() === document || el.getClientRects().length === 0 || window.getComputedStyle(el).visibility === "hidden") continue;
    for (const n of Array.from(el.childNodes)) if (n.nodeType === 3) parts.push(n.textContent || "");
  }
  return parts.join(" ").replace(/\s+/g, " ").trim().slice(0, 50_000);
}

/** A file input is filled with setInputFiles: a click that would open the native chooser is cancelled. */
export function blockFileChooser(): void {
  const w = window as Window & { __applyosNoChooser?: boolean };
  if (w.__applyosNoChooser) return;
  w.__applyosNoChooser = true;
  window.addEventListener(
    "click",
    (e) => {
      const target = e.composedPath()[0];
      if (target instanceof HTMLInputElement && target.type === "file") e.preventDefault();
    },
    true,
  );
  // A detached input never reaches the window.
  const click = HTMLInputElement.prototype.click;
  HTMLInputElement.prototype.click = function (this: HTMLInputElement) {
    if (this.type !== "file") click.call(this);
  };
}
