import { parseWatchInput, type WatchAts } from "./watch-url";

export interface DiscoveredBoard {
  readonly ats: WatchAts;
  readonly token: string;
  /** Company name when the list knows it; else the token is shown. */
  readonly name?: string;
  /** How many links in the list point at this board. */
  readonly links: number;
}

const BOARD_LINK =
  /https:\/\/(?:boards|job-boards|boards\.eu|job-boards\.eu)\.greenhouse\.io\/[^\s"'<>()[\]]+|https:\/\/jobs(?:\.eu)?\.lever\.co\/[^\s"'<>()[\]]+|https:\/\/jobs\.ashbyhq\.com\/[^\s"'<>()[\]]+/gi;

/** Boards linked from a public job list (markdown or HTML), most linked first. */
export function extractBoards(text: string): DiscoveredBoard[] {
  const found = new Map<string, DiscoveredBoard>();
  for (const match of text.matchAll(BOARD_LINK)) {
    const parsed = parseWatchInput(match[0].replaceAll("&amp;", "&"));
    if (!parsed.ok || parsed.token.toLowerCase() === "embed") continue;
    const key = `${parsed.ats}:${parsed.token.toLowerCase()}`;
    const existing = found.get(key);
    found.set(key, { ats: parsed.ats, token: existing?.token ?? parsed.token, links: (existing?.links ?? 0) + 1 });
  }
  return [...found.values()].sort((a, b) => b.links - a.links);
}
