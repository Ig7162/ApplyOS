"use server";

import { and, eq, inArray } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { submitInlineFixAction, tickConsentAction } from "@/app/applications/[id]/live/inline-fix-actions";
import { db } from "@/db";
import { loadDemo } from "@/db/demo-mode";
import { saveLearnedAnswers } from "@/db/learned-answers";
import { loadSaveSources, saveForNextTime } from "@/db/profile-save";
import { cardId, loadDeck } from "@/db/question-deck";
import { applications, preparedApplications } from "@/db/schema";
import { saveNamedFact, saveResumeFact, saveSetupAnswer } from "@/db/setup-answers";
import { releaseSettled } from "@/db/xray";
import { normalizeLabel } from "@/domain/form-field-mapping";
import { checkFixValues, INLINE_TEXT_MAX, INLINE_VALUES_MAX } from "@/domain/inline-fix";
import { learnedKindSchema } from "@/domain/learned-answers";
import { formAnswer } from "@/domain/profile-save";
import { factPost, memberValues, type DeckCard, type DeckMember } from "@/domain/question-deck";
import { getRunQueue } from "@/lib/queue-server";
import { reportKeyring } from "@/lib/report-keyring";
import { returnAnswered } from "@/lib/return-answered";
import { verifySession } from "@/lib/session";
import { enqueueOrWakeRun } from "@/queue/enqueue";

const idSchema = z.string().regex(/^[0-9a-f]{32}$/);
const valuesSchema = z.array(z.string().max(INLINE_TEXT_MAX)).min(1).max(INLINE_VALUES_MAX);
const optionsSchema = z.object({ remember: z.boolean().optional(), replace: z.boolean().optional() }).optional();

const GONE = "That question isn't waiting any more.";
const INVALID = "Check the answer and try again.";
const DEMO = "Answering is off in demo mode.";
const NOT_KEPT = "That answer can't be saved for later. Answer it when the form is open.";

/** A running form that was asked to fill the answer; `getInlineFixStateAction` says how it went. */
export interface DeckSent {
  applicationId: string;
  company: string;
  label: string;
  at: string;
}

export type DeckAnswerResult =
  /** `touched`: jobs that took the answer. `left`: companies whose form cannot take it, still open for that job. */
  | { ok: true; sent: DeckSent[]; touched: string[]; left: string[] }
  /** Something else is saved for next time: ask, then call again with `replace`, or without `remember`. */
  | { ok: false; replace: { name: string; current: string } }
  | { ok: false; error: string };

async function cardOf(userId: string, id: string): Promise<{ card: DeckCard; loaded: Awaited<ReturnType<typeof loadDeck>> } | null> {
  const loaded = await loadDeck(db, userId, reportKeyring());
  const card = loaded.deck.cards.find((c) => cardId(c.key) === id);
  return card && card.type !== "form" ? { card, loaded } : null;
}

interface Applied {
  sent: DeckSent[];
  touched: Set<string>;
  left: Set<string>;
  error?: string | undefined;
}

const nothing = (): Applied => ({ sent: [], touched: new Set(), left: new Set() });

/** One open or parked form, through the ordinary inline fix: same ownership, eligibility and typing guards. */
async function toForm(out: Applied, m: DeckMember, send: () => ReturnType<typeof submitInlineFixAction>): Promise<boolean> {
  try {
    const result = await send();
    if (!result.ok) {
      out.left.add(m.company);
      out.error = result.error;
      return false;
    }
    out.touched.add(m.applicationId);
    if (!result.saved) out.sent.push({ applicationId: m.applicationId, company: m.company, label: m.item.label, at: result.at });
    return true;
  } catch {
    // Never the error itself: it can quote the answer.
    out.left.add(m.company);
    return false;
  }
}

/** A read-ahead form: the answer is kept as a learned answer, which its run uses. */
async function keep(userId: string, m: DeckMember, values: string[], done: Set<string>): Promise<boolean> {
  const kind = learnedKindSchema.safeParse(m.item.kind);
  if (!kind.success) return false;
  const once = `${normalizeLabel(m.item.label)}|${kind.data}`;
  if (done.has(once)) return true;
  const options = m.item.fix?.options ?? [];
  const saved = await saveLearnedAnswers(db, userId, m.applicationId, [
    { label: m.item.label, labelKey: normalizeLabel(m.item.label), kind: kind.data, values, ...(options.length > 0 ? { optionsSeen: options } : {}) },
  ]);
  if (saved > 0) done.add(once);
  return saved > 0;
}

/** Wakes what has nothing left to ask, and queues prepared ones that now have everything. */
async function carryOn(userId: string): Promise<void> {
  for (const r of await releaseSettled(db, userId, reportKeyring())) {
    await enqueueOrWakeRun(getRunQueue(), db, r.applicationId, r.attemptCount).catch(() => undefined);
  }
  await returnAnswered(userId);
  for (const path of ["/review", "/review/questions", "/review/batch", "/applications"]) revalidatePath(path);
}

function finish(out: Applied): DeckAnswerResult {
  return { ok: true, sent: out.sent, touched: [...out.touched], left: [...out.left] };
}

const CHOICE_KINDS: ReadonlySet<string> = new Set(["select", "radio", "combobox"]);

/** "Save and use": the profile or /setup fact first, then every form that asked for it. */
async function answerFact(userId: string, card: DeckCard, value: string): Promise<DeckAnswerResult> {
  const fact = card.fact!;
  const posted = factPost(fact, value);
  if (posted === null) return { ok: false, error: INVALID };
  const keyring = reportKeyring();
  const to = fact.target;
  if (to.store === "setup" || to.store === "named") {
    const done = to.store === "named" ? await saveNamedFact(db, userId, to.question, posted) : await saveSetupAnswer(db, userId, to.id, [posted], keyring);
    if (!done.ok) return { ok: false, error: done.error };
  } else {
    const done = await saveResumeFact(
      db, userId,
      to.store === "postalCode" ? { field: "postalCode", value: posted } : { field: to.store === "gpa" ? "gpa" : to.which, education: to.education, value: posted },
    );
    if (!done) return { ok: false, error: "Not saved: add this one on your profile." };
  }

  const out = nothing();
  const sources = await loadSaveSources(db, userId, keyring);
  for (const m of card.members) {
    // A prepared or queued job's own rules read the saved fact when it runs. They also pick from a list that was never
    // read, which a value kept now could only match by luck.
    if (m.mode === "prepared" && m.item.entry && CHOICE_KINDS.has(m.item.kind) && !m.item.entry.options?.length) {
      out.touched.add(m.applicationId);
      continue;
    }
    const typed = m.mode !== "queued" && m.item.fix && m.item.entry && sources ? formAnswer(m.item.entry, sources) : null;
    if (typed) await toForm(out, m, () => submitInlineFixAction(m.applicationId, m.item.label, typed, true));
    else if (m.mode === "waiting" || (m.mode === "prepared" && m.item.fix)) out.left.add(m.company);
    else out.touched.add(m.applicationId);
  }
  await carryOn(userId);
  return finish(out);
}

/**
 * One answer for every job asking the same thing. The card, its jobs, labels, kinds and options are computed here; the
 * browser names a card and gives values. Nothing is submitted.
 */
export async function answerDeckAction(id: string, values: string[], options?: { remember?: boolean; replace?: boolean }): Promise<DeckAnswerResult> {
  const { userId } = await verifySession();
  const input = z.object({ id: idSchema, values: valuesSchema, options: optionsSchema }).safeParse({ id, values, options });
  if (!input.success) return { ok: false, error: INVALID };
  if ((await loadDemo(db, userId)).on) return { ok: false, error: DEMO };
  const found = await cardOf(userId, input.data.id);
  if (!found) return { ok: false, error: GONE };
  const { card } = found;
  if (card.type === "fact") return answerFact(userId, card, input.data.values[0]!);
  if (card.type !== "answer") return { ok: false, error: GONE };
  const checked = checkFixValues(card, input.data.values);
  if (!checked) return { ok: false, error: INVALID };

  const first = card.members.find((m) => m.mode !== "queued");
  if (input.data.options?.remember && first) {
    const own = memberValues(first.item, checked);
    const kept = own
      ? await saveForNextTime(db, userId, reportKeyring(), { applicationId: first.applicationId, label: first.item.label, values: own, replace: input.data.options.replace === true })
      : null;
    if (kept?.status === "replace") return { ok: false, replace: { name: kept.name, current: kept.current } };
    if (kept?.status === "unsaved") return { ok: false, error: kept.error };
  }

  const out = nothing();
  const learned = new Set<string>();
  for (const m of card.members) {
    const own = memberValues(m.item, checked);
    if (!own) {
      out.left.add(m.company);
      continue;
    }
    if (m.mode === "queued") {
      if (await keep(userId, m, own, learned).catch(() => false)) out.touched.add(m.applicationId);
      else {
        out.left.add(m.company);
        out.error = NOT_KEPT;
      }
      continue;
    }
    // A parked form has saved it already; a running one may not, if the fill fails.
    if ((await toForm(out, m, () => submitInlineFixAction(m.applicationId, m.item.label, own, true))) && m.mode === "waiting") {
      await keep(userId, m, own, learned).catch(() => false);
    }
  }
  if (out.touched.size === 0) return { ok: false, error: out.error ?? INVALID };
  await carryOn(userId);
  return finish(out);
}

/** "I agree - tick this box", for the one form and the exact wording on the card. */
export async function tickDeckAction(id: string): Promise<DeckAnswerResult> {
  const { userId } = await verifySession();
  const input = idSchema.safeParse(id);
  if (!input.success) return { ok: false, error: INVALID };
  if ((await loadDemo(db, userId)).on) return { ok: false, error: DEMO };
  const found = await cardOf(userId, input.data);
  if (!found || found.card.type !== "consent") return { ok: false, error: GONE };
  const out = nothing();
  for (const m of found.card.members) await toForm(out, m, () => tickConsentAction(m.applicationId, m.item.label, m.item.text, true));
  if (out.touched.size === 0) return { ok: false, error: out.error ?? GONE };
  await carryOn(userId);
  return finish(out);
}

export interface DeckProgress {
  /** Queued or running: finishing without the user. */
  finishing: number;
  /** Filled and waiting for the user's look. */
  ready: number;
  submitted: number;
}

/** How the jobs that just took an answer are doing. Ids that are not this user's count for nothing. */
export async function getDeckProgressAction(ids: string[]): Promise<DeckProgress> {
  const { userId } = await verifySession();
  const out: DeckProgress = { finishing: 0, ready: 0, submitted: 0 };
  const input = z.array(z.string().uuid()).min(1).max(200).safeParse(ids);
  if (!input.success) return out;
  const rows = await db
    .select({ status: applications.status, reason: applications.humanActionReason, code: applications.failureCode, parked: preparedApplications.reason })
    .from(applications)
    .leftJoin(preparedApplications, and(eq(preparedApplications.applicationId, applications.id), eq(preparedApplications.userId, userId)))
    .where(and(eq(applications.userId, userId), inArray(applications.id, input.data)));
  for (const r of rows) {
    if (r.status === "QUEUED" || r.status === "RUNNING") out.finishing++;
    else if (r.status === "SUBMITTED") out.submitted++;
    else if ((r.status === "AWAITING_HUMAN" && r.reason === "FINAL_REVIEW") || (r.code === "PREPARED" && r.parked === "FINAL_REVIEW")) out.ready++;
  }
  return out;
}
