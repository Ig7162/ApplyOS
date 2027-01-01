/**
 * What domain/question-deck.ts needs, read from the user's own rows. Everything is scoped by `userId`, the browser
 * names a card by an opaque id and the deck is computed again here every time. Entries hold personal data: never log.
 */
import { getJobSearches } from "@/db/job-searches";
import { savedAccountsFor } from "@/db/workday-accounts";
import { ACCOUNT_SENTENCE, accountNeed } from "@/domain/workday-account";
import { createHash } from "node:crypto";
import { and, count, desc, eq, inArray, or } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { getOwnedLiveSummary } from "@/db/application-queries";
import { estimateByUrl } from "@/db/closing-soon";
import { listCorrections } from "@/db/corrections";
import { getFitProfile } from "@/db/jobs";
import { listPrepared, type PreparedItem } from "@/db/prepared";
import { listLearnedAnswers } from "@/db/learned-answers";
import { loadSaveSources } from "@/db/profile-save";
import { readyNow } from "@/db/returns";
import { getRunReport, listUserAnswered } from "@/db/run-reports";
import { applications, jobPostings, preparedApplications } from "@/db/schema";
import { heldForReadiness } from "@/db/site-readiness";
import { answerContexts, loadXrayViews } from "@/db/xray";
import { waitingForSchema } from "@/domain/auto-return";
import { isGreyedButton, isNoticeGate } from "@/domain/block-page";
import { endingOf, preparedEnding, returnsByItself } from "@/domain/ending";
import type { FillReportEntry } from "@/domain/fill-report";
import { normalizeLabel } from "@/domain/form-field-mapping";
import { bestScoreFit } from "@/domain/job-match";
import { jobSignalsSchema } from "@/domain/job-signals";
import { currentValue, saveTargetFor } from "@/domain/profile-save";
import { buildDeck, maySettle, reportItems, xrayItems, type Deck, type DeckApp } from "@/domain/question-deck";
import type { EeoKeyring } from "@/lib/eeo-crypto";

/** Newest first, so a long tail of old prepared applications cannot crowd out current ones. */
const MAX_APPLICATIONS = 200;

const WALL_REASONS = new Set(["LOGIN_REQUIRED", "CAPTCHA", "WORKDAY_ACCOUNT"]);
export const NOT_SHOWN_WHY = "Something on this form can only be done on the site.";

export interface LoadedDeck {
  deck: Deck;
  apps: DeckApp[];
  sources: Awaited<ReturnType<typeof loadSaveSources>>;
}

export async function loadDeck(db: Db, userId: string, keyring: EeoKeyring | null, now = new Date()): Promise<LoadedDeck> {
  const rows = await db
    .select({
      id: applications.id, company: applications.company, role: applications.role, status: applications.status,
      jobUrl: applications.jobUrl, key: applications.jobUrlNormalized, reason: applications.humanActionReason,
      waitingSince: applications.awaitingHumanSince, failedAt: applications.failedAt, queuedAt: applications.queuedAt,
      waiting: preparedApplications.waiting, profileId: applications.candidateProfileId,
    })
    .from(applications)
    .leftJoin(preparedApplications, and(eq(preparedApplications.applicationId, applications.id), eq(preparedApplications.userId, userId)))
    .where(
      and(
        eq(applications.userId, userId),
        or(
          eq(applications.status, "AWAITING_HUMAN"),
          and(eq(applications.status, "FAILED"), eq(applications.failureCode, "PREPARED")),
          and(eq(applications.status, "QUEUED"), eq(applications.attemptCount, 0)),
        ),
      ),
    )
    .orderBy(desc(applications.queuedAt))
    .limit(MAX_APPLICATIONS);
  const sources = await loadSaveSources(db, userId, keyring);
  if (rows.length === 0) return { deck: buildDeck([]), apps: [], sources };

  const [prepared, corrections, views, estimates, postings] = await Promise.all([
    listPrepared(db, userId),
    listCorrections(db, userId, keyring),
    loadXrayViews(db, userId, keyring, { queuedNew: true }),
    estimateByUrl(db, rows.map((r) => r.key), now),
    db.select().from(jobPostings).where(inArray(jobPostings.urlNormalized, rows.map((r) => r.key))),
  ]);
  const [criteria, profile] = postings.length > 0 ? await Promise.all([getJobSearches(db, userId), getFitProfile(db, userId, now)]) : [null, null];
  const fitOf = (key: string): number | null => {
    const posting = postings.find((p) => p.urlNormalized === key);
    if (!posting || !criteria || !profile) return null;
    const signals = jobSignalsSchema.safeParse(posting.signals);
    return bestScoreFit({ ...posting, signals: signals.success ? signals.data : null }, criteria, profile).score;
  };

  // Nothing is asked about a job that will not start. A failed check asks as before.
  const held = await heldForReadiness(db, userId, { now }).catch(() => new Map<string, string>());

  const contextFor = await answerContexts(db, userId, keyring, rows.map((r) => r.profileId));
  const learned = new Set((await listLearnedAnswers(db, userId)).map((l) => l.labelKey));

  const apps: DeckApp[] = [];
  for (const row of rows) {
    const base = {
      applicationId: row.id, company: row.company, role: row.role, jobUrl: row.jobUrl,
      urgency: estimates.get(row.key)?.urgency ?? null, fit: fitOf(row.key),
    };

    if (row.status === "QUEUED") {
      const view = held.has(row.id) ? undefined : views.find((v) => v.applicationId === row.id);
      if (!view) continue;
      const items = xrayItems(view.questions, sources);
      if (items.length > 0) apps.push({ ...base, mode: "queued", since: row.queuedAt, items, stuck: false, wall: null });
      continue;
    }

    const mode = row.status === "AWAITING_HUMAN" ? "waiting" : "prepared";
    const parked: PreparedItem | undefined = mode === "prepared" ? prepared.find((p) => p.id === row.id) : undefined;
    if (mode === "prepared" && (!parked || (!parked.sent && (parked.postingClosed || parked.archived)))) continue;
    const report = await getRunReport(db, userId, row.id, keyring);
    let entries: FillReportEntry[] = [];
    if (report?.readable) {
      const { needsYou, ai, filled, autoAck, skipped } = report.view;
      entries = [...needsYou, ...ai, ...filled, ...autoAck, ...skipped];
    }
    const waiting = waitingForSchema.safeParse(row.waiting);
    // Open again after it came back = the site did not take it, if the user ever gave an answer (a rule's try is not one).
    const asked = waiting.success ? [...waiting.data.refused, ...(mode === "waiting" ? waiting.data.returned : [])] : [];
    const answeredHere = asked.length > 0 ? await listUserAnswered(db, userId, row.id, keyring) : new Set<string>();
    const readyThen = (label: string) => waiting.data?.asked.find((a) => a.label === label)?.readyThen === true;
    const gaveAnswer = (label: string): boolean => {
      if (answeredHere.has(label)) return true;
      // A saved answer counts only if it was there when the form was tried, not one given since.
      if (!readyThen(label) && !waiting.data?.returned.includes(label)) return false;
      if (learned.has(normalizeLabel(label))) return true;
      const entry = entries.find((e) => e.label === label);
      const target = entry && sources ? saveTargetFor(entry, entries, sources) : null;
      return target?.store === "setup" && currentValue(target, sources!) !== null;
    };
    const refused = asked.filter(gaveAnswer);
    const found = reportItems(entries, { prepared: mode === "prepared", refused, corrections, sources });

    const reason = parked ? parked.reason : row.reason;
    const detail = mode === "waiting" ? ((await getOwnedLiveSummary(db, userId, row.id))?.humanActionDetail ?? null) : null;
    const ending = parked
      ? preparedEnding({ ...parked, needs: found.items.map((i) => i.label) })
      : endingOf({ status: "AWAITING_HUMAN", reason, needs: found.items.length, notice: isNoticeGate(detail) })!;
    const answered = entries.some((e) => e.required && (e.fix?.state === "FILLED" || e.fix?.state === "SAVED"));
    const gate =
      (reason !== null && WALL_REASONS.has(reason)) || isNoticeGate(detail) || isGreyedButton(detail) ||
      (parked !== undefined && !returnsByItself(parked));
    // Nothing to ask here and not a finished form: only the site can say what it wants.
    const unexplained =
      found.items.length === 0 && !answered && reason !== "FINAL_REVIEW" && (entries.length > 0 || reason !== null);
    const saved = gate && !isNoticeGate(detail) && !isGreyedButton(detail)
      ? (parked ? parked.savedAccount : (await savedAccountsFor(db, userId, [{ id: row.id, jobUrl: row.jobUrl, reason }])).get(row.id))
      : undefined;
    const sentence = saved && accountNeed(reason, saved) ? ACCOUNT_SENTENCE[saved] : ending.sentence;
    const wall = gate || found.hidden || unexplained ? (gate ? sentence : NOT_SHOWN_WHY) : null;
    const stuck =
      wall !== null || found.refused || (mode === "waiting" && reason !== "UNKNOWN_FIELD") ||
      (parked !== undefined && !returnsByItself(parked));

    // What a saved answer or rule covers now is not asked again (the check a return uses). An open form still needs
    // typing, and what an answer already covered at the park did not go in, so both stay.
    const context = mode === "prepared" ? await contextFor({ applicationId: row.id, company: row.company, profileId: row.profileId, aiOn: false }) : null;
    const covered = (label: string): boolean => context !== null && !readyThen(label) && readyNow(entries.find((e) => e.label === label)!, context);
    const items = found.items.filter((i) => i.again || !maySettle(i.entry!) || !covered(i.label));

    if (items.length === 0 && wall === null) continue;
    apps.push({ ...base, mode, since: (mode === "waiting" ? row.waitingSince : row.failedAt) ?? new Date(0), items, stuck, wall });
  }
  return { deck: buildDeck(apps), apps, sources };
}

/** What the browser names a card by: the key holds the question's wording. */
export const cardId = (key: string): string => createHash("sha256").update(key).digest("hex").slice(0, 32);

/** Jobs carrying on by themselves after an answer. */
export async function countFinishing(db: Db, userId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(applications)
    .where(and(eq(applications.userId, userId), eq(applications.autoReturn, true), inArray(applications.status, ["QUEUED", "RUNNING"])));
  return row?.n ?? 0;
}
