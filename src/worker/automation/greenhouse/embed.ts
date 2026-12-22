/**
 * Pure URL helpers for company career pages that embed Greenhouse (`?gh_jid=<id>`). No I/O. The board token read from a
 * page is only ever placed into a URL on a fixed Greenhouse host, so page content cannot steer navigation elsewhere.
 */

export interface EmbedBoard {
  /** Greenhouse board token (the `for` parameter). */
  board: string;
  eu: boolean;
}

const BOARD_RE = /^[a-z0-9_-]+$/i;
const EMBED_HOST_RE = /^(?:job-boards|boards)(\.eu)?\.greenhouse\.io$/;
// Any Greenhouse embed URL; its query is parsed separately because sites order params differently
// (Roblox: `?for=roblox&token=…`; Coinbase "Apply now" links: `?token=…&for=coinbase&gh_jid=…`).
const IN_HTML_RE =
  /(?<![a-z0-9.-])(?:job-boards|boards)(\.eu)?\.greenhouse\.io\/embed\/(?:job_board(?:\/js)?|job_app)\?([^"'\s<>]*)/gi;

/** The numeric `gh_jid` of an https URL, else null. */
export function ghJobId(url: string): string | null {
  if (!URL.canParse(url)) return null;
  const u = new URL(url);
  if (u.protocol !== "https:") return null;
  const id = u.searchParams.get("gh_jid");
  return id !== null && /^\d+$/.test(id) ? id : null;
}

/** Board from an iframe `src` pointing at a Greenhouse `embed/job_app`. */
export function boardFromIframeSrc(src: string): EmbedBoard | null {
  const absolute = src.startsWith("//") ? `https:${src}` : src;
  if (!URL.canParse(absolute)) return null;
  const u = new URL(absolute);
  const host = EMBED_HOST_RE.exec(u.hostname.toLowerCase());
  const board = u.searchParams.get("for");
  if (!host || u.pathname !== "/embed/job_app" || board === null || !BOARD_RE.test(board)) return null;
  return { board, eu: host[1] !== undefined };
}

/** First Greenhouse embed URL mentioned anywhere in the document (markup, inline scripts, JSON with escaped slashes). */
export function boardFromHtml(html: string): EmbedBoard | null {
  const text = html.replace(/\\\//g, "/");
  for (const m of text.matchAll(IN_HTML_RE)) {
    const query = (m[2] ?? "").replace(/&amp;/gi, "&").replace(/\\u0026/gi, "&");
    const board = new URLSearchParams(query).get("for");
    if (board !== null && BOARD_RE.test(board)) return { board, eu: m[1] !== undefined };
  }
  return null;
}

export function embedFormUrl(found: EmbedBoard, jobId: string): string {
  const host = found.eu ? "job-boards.eu.greenhouse.io" : "job-boards.greenhouse.io";
  return `https://${host}/embed/job_app?${new URLSearchParams({ for: found.board, token: jobId }).toString()}`;
}
