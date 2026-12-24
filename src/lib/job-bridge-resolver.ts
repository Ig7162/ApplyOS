/**
 * Finds a LinkedIn/Indeed job on the company's own job board. Network access is only through the ordinary ATS
 * fetchers (fixed API hosts, size and time limits, no redirects); no user-supplied URL is ever requested.
 */
import type { JobSourceAts } from "@/db/schema";
import { boardTokenVariants, matchPostings, type BridgePosting, type BridgeQuery } from "@/domain/job-bridge";
import { isBlockedSite } from "@/domain/job-posting";
import { isValidSourceSlug } from "@/domain/job-sources";
import { isWatchAts, type WatchAts } from "@/domain/watch-url";
import { fetchJobSource, type FetcherDeps } from "./ats-fetchers";

export interface KnownPosting extends BridgePosting {
  readonly ats: JobSourceAts;
}

export interface KnownCompany {
  readonly sources: ReadonlyArray<{ ats: JobSourceAts; slug: string }>;
  readonly postings: readonly KnownPosting[];
}

export interface Board {
  readonly ats: WatchAts;
  readonly token: string;
}

export type BridgeResolution =
  | { readonly kind: "found"; readonly matches: KnownPosting[] }
  | { readonly kind: "none"; readonly watch: Board | null }
  | { readonly kind: "unreachable" };

export const MAX_BOARD_PROBES = 9;
const BOARDS: readonly WatchAts[] = ["GREENHOUSE", "LEVER", "ASHBY"];

/** Known boards first, then each token on the three job boards; one round per token, deduplicated and capped. */
export function boardRounds(knownBoards: readonly Board[], tokens: readonly string[], max = MAX_BOARD_PROBES): Board[][] {
  const rounds = [knownBoards, ...tokens.map((token) => BOARDS.map((ats) => ({ ats, token })))];
  const seen = new Set<string>();
  let budget = max;
  return rounds.map((round) =>
    round.filter((b) => {
      const key = `${b.ats}:${b.token.toLowerCase()}`;
      if (budget <= 0 || seen.has(key) || !isValidSourceSlug(b.ats, b.token)) return false;
      seen.add(key);
      budget -= 1;
      return true;
    }),
  );
}

export async function resolveBridge(query: BridgeQuery, known: KnownCompany, deps: FetcherDeps): Promise<BridgeResolution> {
  const stored = matchPostings(query, known.postings);
  if (stored.length > 0) return { kind: "found", matches: stored };

  // Boards already known for the company first (the stored list may be hours old), then guesses.
  const knownBoards = known.sources.flatMap((s) => (isWatchAts(s.ats) ? [{ ats: s.ats, token: s.slug }] : []));

  let watch: Board | null = null;
  let failed = false;
  for (const round of boardRounds(knownBoards, boardTokenVariants(query.company))) {
    const results = await Promise.all(
      round.map(async (board) => ({
        board,
        outcome: await fetchJobSource(board.ats, board.token, deps).catch(() => ({ ok: false as const, code: "NETWORK" as const })),
      })),
    );
    const postings: KnownPosting[] = [];
    for (const { board, outcome } of results) {
      if (!outcome.ok) {
        if (outcome.code !== "NOT_FOUND") failed = true;
        continue;
      }
      watch ??= board;
      for (const p of outcome.postings) {
        if (!isBlockedSite(new URL(p.url).hostname)) postings.push({ title: p.title, location: p.location, url: p.url, ats: board.ats });
      }
    }
    const matches = matchPostings(query, postings);
    if (matches.length > 0) return { kind: "found", matches };
    if (watch) break; // the company's board answered; further guesses would be other companies
  }
  return watch || !failed ? { kind: "none", watch } : { kind: "unreachable" };
}
