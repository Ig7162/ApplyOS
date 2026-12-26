/**
 * The in-page half of a form copy: ONE read of the rendered page as a plain tree (open shadow roots included), with the
 * few layout facts a replay needs. Self-contained: it runs inside the page. It changes nothing, not even a marker
 * attribute, and never reads what a box holds. What is kept is decided outside, by domain/form-copy.ts.
 */
export function captureFormCopy(arg: { maxNodes: number }): unknown {
  // A page asking for a password is a sign-in: never copied.
  const shownPassword = (root: Document | ShadowRoot): boolean =>
    Array.from(root.querySelectorAll("*")).some(
      (e) => (e.tagName === "INPUT" && (e.getAttribute("type") || "").toLowerCase() === "password" && e.getClientRects().length > 0) || (e.shadowRoot !== null && shownPassword(e.shadowRoot)),
    );
  if (shownPassword(document)) return null;

  const SKIP = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|LINK|META|SVG|IMG|PICTURE|VIDEO|AUDIO|CANVAS|OBJECT|EMBED)$/i;
  const DISPLAY: Record<string, string> = {
    DIV: "block", P: "block", FORM: "block", SECTION: "block", MAIN: "block", UL: "block", OL: "block", H1: "block", H2: "block", H3: "block",
    H4: "block", H5: "block", H6: "block", HEADER: "block", FOOTER: "block", NAV: "block", ARTICLE: "block", FIELDSET: "block", LEGEND: "block",
    LI: "list-item", SPAN: "inline", A: "inline", LABEL: "inline", B: "inline", I: "inline", EM: "inline", STRONG: "inline", BODY: "block",
    INPUT: "inline-block", SELECT: "inline-block", TEXTAREA: "inline-block", BUTTON: "inline-block", OPTION: "block",
    TABLE: "table", TBODY: "table-row-group", TR: "table-row", TD: "table-cell", TH: "table-cell",
  };
  const CONTROL = 'input, select, textarea, button, a, label, [role="button"], [role="radio"], [role="checkbox"], [role="combobox"], [role="switch"], [role="option"], [role="tab"]';
  /** Elements whose place matters: what can be acted on, and what may be drawn over a choice box. */
  const placed = (el: Element, st: CSSStyleDeclaration): boolean => {
    if (el.tagName === "OPTION" || st.display === "none" || st.display === "contents") return false;
    if (st.position === "absolute" || st.position === "fixed") return true;
    if (el.matches(CONTROL)) return true;
    const parent = el.parentElement;
    return parent !== null && Array.from(parent.children).some((c) => c !== el && c.matches('input[type="radio"], input[type="checkbox"]'));
  };

  let nodes = 0;
  const walk = (el: Element, parent: CSSStyleDeclaration | null, origin: { x: number; y: number }, depth: number): Record<string, unknown> | null => {
    if (SKIP.test(el.tagName) || depth > 58 || nodes >= arg.maxNodes) return null;
    nodes += 1;
    const tag = el.tagName.toLowerCase();
    const attrs: Record<string, string> = {};
    for (const a of Array.from(el.attributes)) {
      const name = a.name.toLowerCase();
      // Values are only ever taken from a button's own words and a placeholder option.
      if (name === "value") {
        const type = (el.getAttribute("type") || "").toLowerCase();
        if (!(el.tagName === "OPTION" && a.value === "") && !(el.tagName === "INPUT" && /^(submit|button|reset)$/.test(type))) continue;
      }
      if (name === "style" || name === "src" || name === "srcdoc" || name === "action" || name.startsWith("on")) continue;
      attrs[name] = name === "href" ? "#" : a.value.slice(0, 2000);
    }
    const st = window.getComputedStyle(el);
    const facts: Record<string, unknown> = {};
    const usual = DISPLAY[el.tagName] ?? "inline";
    if (st.display !== usual && !(el.tagName === "SLOT" && st.display === "contents")) facts.d = st.display;
    if (st.visibility !== (parent ? parent.visibility : "visible")) facts.v = st.visibility;
    if (st.opacity !== "1") facts.o = Number(st.opacity);
    if (st.pointerEvents === "none" && parent?.pointerEvents !== "none") facts.pe = false;
    if (st.pointerEvents !== "none" && parent?.pointerEvents === "none") facts.pe = true;
    if (/[*\u2731]/.test(window.getComputedStyle(el, "::after").content)) facts.star = true;
    let next = origin;
    if (tag !== "body" && placed(el, st)) {
      const r = el.getBoundingClientRect();
      const fixed = st.position === "fixed";
      const x = fixed ? r.left : r.left + window.scrollX;
      const y = fixed ? r.top : r.top + window.scrollY;
      facts.p = fixed ? "fixed" : "absolute";
      facts.x = Math.round(fixed ? x : x - origin.x);
      facts.y = Math.round(fixed ? y : y - origin.y);
      facts.w = Math.round(r.width);
      facts.h = Math.round(r.height);
      next = { x: r.left + window.scrollX, y: r.top + window.scrollY };
      const z = Number(st.zIndex);
      if (Number.isInteger(z)) facts.z = z;
    }
    if (tag === "iframe") {
      const src = el.getAttribute("src") || "";
      let same = false;
      try {
        same = src !== "" && new URL(src, document.baseURI).origin === window.location.origin;
      } catch {
        same = false;
      }
      facts.frame = same ? "same-origin" : "cross-origin";
      return { t: tag, s: facts };
    }
    const children = (list: NodeList): unknown[] => {
      const out: unknown[] = [];
      for (const n of Array.from(list)) {
        if (out.length >= 3000) break;
        if (n.nodeType === 3) out.push((n.textContent || "").slice(0, 10_000));
        else if (n.nodeType === 1) {
          const child = walk(n as Element, st, next, depth + 1);
          if (child) out.push(child);
        }
      }
      return out;
    };
    const editable = tag === "textarea" || (el as HTMLElement).isContentEditable;
    return {
      t: tag,
      a: attrs,
      s: facts,
      c: editable ? [] : children(el.childNodes),
      ...(el.shadowRoot ? { shadow: children(el.shadowRoot.childNodes) } : {}),
    };
  };
  if (!document.body) return null;
  const body = walk(document.body, null, { x: 0, y: 0 }, 0);
  return body && nodes < arg.maxNodes ? { title: document.title.slice(0, 1000), body } : null;
}
