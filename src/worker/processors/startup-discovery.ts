/**
 * Startup discovery: reads a public list of startups (at most weekly unless forced), then finds more of their job
 * boards each run within a request budget. Hosts are fixed; company data only picks a validated board token.
 * Logs counts only.
 */
import { z } from "zod";
import type { Logger } from "pino";
import type { Db } from "@/db/application-transitions";
import { ensureStarterSources, listUsersWithSearch, runMatchingForUser } from "@/db/jobs";
import {
  countStartupSources,
  lastListedAt,
  linkKnownSource,
  listDueStartups,
  MAX_STARTUP_SOURCES,
  offerStartupWatches,
  saveStartupBoard,
  saveStartupList,
  saveStartupMiss,
  type StartupCompany,
} from "@/db/startups";
import { extractBoards } from "@/domain/feed-discovery";
import { companyKey } from "@/domain/job-bridge";
import { isBlockedSite } from "@/domain/job-posting";
import { MAX_STARTUP_TOKENS, parseYcCompanies, startupTokens } from "@/domain/startups";
import type { WatchAts } from "@/domain/watch-url";
import { readLimited, type FetchLike, type NormalizedPosting } from "@/lib/ats-fetchers";
import { pollBoard } from "@/lib/feed-fetch";
import { SIMPLIFY_LIST_URL } from "@/lib/simplify-fetch";
import { boardRounds, type Board } from "@/lib/job-bridge-resolver";

/** The yc-oss project's published copy of YC's public company directory (ycombinator.com itself is never read). */
export const YC_LIST_URL = "https://yc-oss.github.io/api/companies/hiring.json";
export const LIST_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
const MAX_YC_BYTES = 15 * 1024 * 1024;
const MAX_README_BYTES = 5 * 1024 * 1024;
const HOST_CONCURRENCY = 2;
const PROBES_PER_COMPANY = 3 * MAX_STARTUP_TOKENS;

export interface StartupDiscoveryDeps {
  readonly db: Db;
  readonly log: Logger;
  readonly fetch: FetchLike;
  readonly now: () => Date;
  readonly sleep: (ms: number) => Promise<void>;
  /** 0..1, for jitter. */
  readonly random: () => number;
  readonly jitterMs: number;
  readonly requestBudget: number;
  readonly signal?: AbortSignal;
}

export interface StartupDiscoveryReport {
  listed: number;
  tried: number;
  found: number;
  linked: number;
  none: number;
  errors: number;
  capped: number;
  requests: number;
  offered: number;
}

async function getText(fetch: FetchLike, url: string, maxBytes: number): Promise<string> {
  const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(30_000), headers: { "user-agent": "ApplyOS-job-discovery" } });
  if (!res.ok) throw new Error(`startup list answered ${res.status}`);
  return readLimited(res, maxBytes);
}

async function refreshList(deps: StartupDiscoveryDeps, force: boolean): Promise<number> {
  const last = await lastListedAt(deps.db, "yc");
  if (!force && last && deps.now().getTime() - last.getTime() < LIST_MAX_AGE_MS) return 0;
  const listings = parseYcCompanies(JSON.parse(await getText(deps.fetch, YC_LIST_URL, MAX_YC_BYTES)));
  if (!listings?.length) throw new Error("startup list had no usable companies");
  await saveStartupList(deps.db, "yc", listings, deps.now());
  return listings.length;
}

/** Boards the SimplifyJobs new-grad list links to, so a company's real job board is tried before the others. */
async function boardHints(deps: StartupDiscoveryDeps): Promise<Map<string, WatchAts>> {
  try {
    const boards = extractBoards(await getText(deps.fetch, SIMPLIFY_LIST_URL, MAX_README_BYTES));
    return new Map(boards.map((b) => [b.token.toLowerCase(), b.ats]));
  } catch {
    return new Map(); // only an ordering hint
  }
}

const boardName = z.object({ name: z.string() });

interface Run {
  readonly deps: StartupDiscoveryDeps;
  readonly report: StartupDiscoveryReport;
  /** Hosts that answered 429: left alone for the rest of the run. */
  readonly blocked: Set<WatchAts>;
  remaining: number;
  full: boolean;
}

/**
 * Greenhouse names its boards, so a guessed token can be checked against the company. Lever and Ashby do not.
 * Null = could not ask.
 */
async function greenhouseNameFits(run: Run, token: string, company: string): Promise<boolean | null> {
  run.remaining -= 1;
  run.report.requests += 1;
  try {
    const url = `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(token)}`;
    const name = boardName.safeParse(JSON.parse(await getText(run.deps.fetch, url, 1024 * 1024)));
    if (!name.success) return null;
    const a = companyKey(name.data.name);
    const b = companyKey(company);
    return a !== "" && b !== "" && (a.startsWith(b) || b.startsWith(a));
  } catch {
    return null;
  }
}

/** "skipped" = stopped by the budget or a rate limit, so the company keeps its turn. */
type Probe = { kind: "found"; board: Board; postings: NormalizedPosting[] } | { kind: "none" | "error" | "skipped" };

async function probe(run: Run, company: StartupCompany, hints: Map<string, WatchAts>): Promise<Probe> {
  const { deps } = run;
  const tokens = startupTokens(company).slice(0, MAX_STARTUP_TOKENS);
  const hinted = tokens.flatMap((token) => {
    const ats = hints.get(token);
    return ats ? [{ ats, token }] : [];
  });
  let failed = false;
  let skipped = false;
  for (const board of boardRounds(hinted, tokens, PROBES_PER_COMPANY).flat()) {
    // Lever may need a second request (EU host). Reserved up front so the two workers cannot overspend.
    const cost = board.ats === "LEVER" ? 2 : 1;
    if (run.blocked.has(board.ats) || run.remaining < cost || deps.signal?.aborted) {
      skipped = true;
      continue;
    }
    run.remaining -= cost;
    await deps.sleep(Math.floor(deps.random() * deps.jitterMs));
    const poll = await pollBoard(board.ats, board.token, { etag: null, lastModified: null }, { fetch: deps.fetch, now: deps.now });
    run.remaining += cost - poll.requests;
    run.report.requests += poll.requests;
    if (poll.kind === "error") {
      if (poll.status === 429) {
        run.blocked.add(board.ats);
        skipped = true;
      } else if (poll.code !== "NOT_FOUND") failed = true;
      continue;
    }
    if (poll.kind !== "ok") continue;
    // An empty board says too little to claim it is this company's.
    const postings = poll.postings.filter((p) => !isBlockedSite(new URL(p.url).hostname));
    if (postings.length === 0) continue;
    if (board.ats === "GREENHOUSE") {
      if (run.remaining < 1) {
        skipped = true;
        continue;
      }
      const fits = await greenhouseNameFits(run, board.token, company.name);
      if (fits === null) failed = true;
      if (fits !== true) continue;
    }
    return { kind: "found", board, postings };
  }
  return { kind: skipped ? "skipped" : failed ? "error" : "none" };
}

async function resolve(run: Run, company: StartupCompany, hints: Map<string, WatchAts>): Promise<void> {
  const { deps, report } = run;
  if (await linkKnownSource(deps.db, company, deps.now())) {
    report.linked += 1;
    return;
  }
  const result = await probe(run, company, hints);
  if (result.kind === "skipped") return;
  report.tried += 1;
  if (result.kind === "found") {
    const saved = await saveStartupBoard(deps.db, company, { ...result.board, postings: result.postings }, deps.now());
    if (saved === "found") report.found += 1;
    else if (saved === "capped") {
      report.capped += 1;
      run.full = true;
    }
    return;
  }
  await saveStartupMiss(deps.db, company, result.kind, deps.now());
  if (result.kind === "none") report.none += 1;
  else report.errors += 1;
}

export async function runStartupDiscovery(deps: StartupDiscoveryDeps, force: boolean): Promise<StartupDiscoveryReport> {
  const report: StartupDiscoveryReport = { listed: 0, tried: 0, found: 0, linked: 0, none: 0, errors: 0, capped: 0, requests: 0, offered: 0 };
  // The starter list only seeds an empty table, so it has to go in before any startup source.
  await ensureStarterSources(deps.db);
  try {
    report.listed = await refreshList(deps, force);
  } catch (err) {
    // The stored list still works; try the download again next run.
    deps.log.warn({ errName: err instanceof Error ? err.name : "unknown" }, "startup list not read");
  }

  const run: Run = { deps, report, blocked: new Set(), remaining: deps.requestBudget, full: (await countStartupSources(deps.db)) >= MAX_STARTUP_SOURCES };
  if (!run.full) {
    const queue = await listDueStartups(deps.db, deps.now(), deps.requestBudget);
    const hints = queue.length > 0 ? await boardHints(deps) : new Map<string, WatchAts>();
    // Two workers, one request each at a time: no job-board host ever sees more than two at once.
    await Promise.all(Array.from({ length: HOST_CONCURRENCY }, async () => {
      while (queue.length > 0 && run.remaining > 0 && run.blocked.size < 3 && !run.full && !deps.signal?.aborted) {
        const company = queue.shift()!;
        try {
          await resolve(run, company, hints);
        } catch (err) {
          deps.log.error({ errName: err instanceof Error ? err.name : "unknown", startupId: company.id }, "startup resolution crashed");
          report.errors += 1;
          await saveStartupMiss(deps.db, company, "error", deps.now()).catch(() => undefined);
        }
      }
    }));
  }

  for (const userId of await listUsersWithSearch(deps.db)) {
    try {
      await runMatchingForUser(deps.db, userId, deps.now());
      report.offered += await offerStartupWatches(deps.db, userId);
    } catch (err) {
      deps.log.error({ err, userId }, "startup matching failed");
    }
  }
  deps.log.info(report, "startup discovery finished");
  return report;
}
