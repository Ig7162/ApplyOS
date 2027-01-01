/** Inline fixes on a PREPARED application: the answer is saved for "Open & finish". Scoped by `userId`. */
import { and, eq, max } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { saveConsentGrant } from "@/db/consent-grants";
import { deleteProof } from "@/db/form-proofs";
import { getRunReport, saveRunReport } from "@/db/run-reports";
import { insertRunSteps } from "@/db/run-timeline";
import { applications, preparedApplications, runSteps } from "@/db/schema";
import { consentTick } from "@/domain/ask-flow";
import { reportEntry } from "@/domain/fill-report";
import { normalizeLabel } from "@/domain/form-field-mapping";
import { answerFix, checkFixValues } from "@/domain/inline-fix";
import { preparedAnswerSchema } from "@/domain/prepared";
import { sanitizeStepLabel, tallyEntries } from "@/domain/run-timeline";
import type { EeoKeyring } from "@/lib/eeo-crypto";
import { decryptPrepared, encryptPrepared } from "@/lib/prepared-crypto";

export type PreparedFix =
  | { ok: true; label: string; kind: string; values: string[]; options: string[] | undefined }
  | { ok: false; reason: "no_key" | "not_pending" | "invalid" };

export async function savePreparedFix(
  db: Db,
  userId: string,
  applicationId: string,
  input: { label: string; values: readonly string[]; at: string },
  keyring: EeoKeyring | null,
): Promise<PreparedFix> {
  if (!keyring) return { ok: false, reason: "no_key" };
  return db.transaction(async (tx): Promise<PreparedFix> => {
    // Locked: two answers at once, or "Open & finish" in between, must not lose one.
    const [app] = await tx
      .select({ attempt: applications.attemptCount })
      .from(applications)
      .where(and(eq(applications.id, applicationId), eq(applications.userId, userId), eq(applications.status, "FAILED"), eq(applications.failureCode, "PREPARED")))
      .for("update");
    const mine = and(eq(preparedApplications.applicationId, applicationId), eq(preparedApplications.userId, userId));
    const [row] = await tx.select().from(preparedApplications).where(mine);
    const report = app && row ? await getRunReport(tx, userId, applicationId, keyring) : null;
    if (!app || !row || !report?.readable) return { ok: false, reason: "not_pending" };
    const { needsYou, ai, filled, autoAck, skipped } = report.view;
    const entries = [...needsYou, ...ai, ...filled, ...autoAck, ...skipped];
    const entry = entries.find((e) => e.label === input.label);
    const fix = entry ? answerFix(entry, entries, true) : null;
    if (!entry || !fix) return { ok: false, reason: "not_pending" };
    const values = checkFixValues(fix, input.values);
    const answer = preparedAnswerSchema.safeParse({ labelKey: normalizeLabel(entry.label), kind: entry.kind, values, origin: "you", typed: true });
    if (!values || !answer.success) return { ok: false, reason: "invalid" };

    const before = row.answers === null ? [] : decryptPrepared(row.answers, { userId, applicationId }, keyring);
    // Unreadable answers are never overwritten.
    if (!before) return { ok: false, reason: "no_key" };
    const answers = [...before.filter((a) => a.labelKey !== answer.data.labelKey || a.kind !== answer.data.kind), answer.data];
    await tx.update(applications).set({ userActiveAt: new Date() }).where(and(eq(applications.id, applicationId), eq(applications.userId, userId)));
    await tx
      .update(preparedApplications)
      .set({
        answers: encryptPrepared(answers, { userId, applicationId }, keyring),
        needs: row.needs.filter((n) => n !== entry.label),
        // The user has had a say in this form, so it is never submitted without them.
        humanTouched: true,
        autoEligible: false,
        // Retention counts from the last answer written.
        createdAt: new Date(),
      })
      .where(mine);
    const saved = reportEntry({
      label: entry.label, kind: entry.kind, required: entry.required, outcome: "FILLED", source: "you", value: values,
      options: entry.options, fix: { state: "SAVED", at: input.at },
    });
    const next = entries.map((e) => (e === entry ? saved : e));
    await saveRunReport(tx, { userId, applicationId, attempt: app.attempt, entries: next }, keyring);
    // The form as it was checked is not the form that will be filled now.
    await deleteProof(tx, userId, applicationId);
    const [last] = await tx
      .select({ seq: max(runSteps.seq) })
      .from(runSteps)
      .where(and(eq(runSteps.userId, userId), eq(runSteps.applicationId, applicationId), eq(runSteps.attempt, app.attempt)));
    await insertRunSteps(tx, [{
      userId, applicationId, attempt: app.attempt, seq: (last?.seq ?? 0) + 1, at: new Date(input.at), kind: "FIELD_FILLED",
      label: sanitizeStepLabel(entry.label) ?? null, counts: tallyEntries(next), acted: true, snapshotKey: null,
    }]);
    return { ok: true, label: entry.label, kind: entry.kind, values, options: entry.options };
  });
}

/**
 * "I agree - tick this box" on a prepared application (no form open): a one-time grant for the next run, and the report
 * shows the box as answered. `wording` must be exactly what the report holds. Nothing else is stored or learned.
 */
export async function savePreparedConsent(
  db: Db,
  userId: string,
  applicationId: string,
  input: { label: string; wording: string; at: string },
  keyring: EeoKeyring | null,
): Promise<PreparedFix> {
  if (!keyring) return { ok: false, reason: "no_key" };
  return db.transaction(async (tx): Promise<PreparedFix> => {
    const [app] = await tx
      .select({ attempt: applications.attemptCount })
      .from(applications)
      .where(and(eq(applications.id, applicationId), eq(applications.userId, userId), eq(applications.status, "FAILED"), eq(applications.failureCode, "PREPARED")))
      .for("update");
    const mine = and(eq(preparedApplications.applicationId, applicationId), eq(preparedApplications.userId, userId));
    const [row] = await tx.select().from(preparedApplications).where(mine);
    const report = app && row ? await getRunReport(tx, userId, applicationId, keyring) : null;
    if (!app || !row || !report?.readable) return { ok: false, reason: "not_pending" };
    const { needsYou, ai, filled, autoAck, skipped } = report.view;
    const entries = [...needsYou, ...ai, ...filled, ...autoAck, ...skipped];
    const entry = entries.find((e) => e.label === input.label);
    const consent = entry ? consentTick(entry, entries) : null;
    if (!entry || !consent || consent.wording !== input.wording) return { ok: false, reason: "not_pending" };
    // For the next run of this application only.
    await saveConsentGrant(tx, userId, applicationId, app.attempt + 1, { label: entry.label, wording: consent.wording }, keyring);
    await tx.update(preparedApplications).set({ needs: row.needs.filter((n) => n !== entry.label), humanTouched: true, autoEligible: false, createdAt: new Date() }).where(mine);
    const marked = reportEntry({
      label: consent.wording, kind: entry.kind, required: entry.required, outcome: entry.outcome, source: entry.source, fix: { state: "SAVED", at: input.at },
    });
    await saveRunReport(tx, { userId, applicationId, attempt: app.attempt, entries: entries.map((e) => (e === entry ? marked : e)) }, keyring);
    await deleteProof(tx, userId, applicationId);
    return { ok: true, label: entry.label, kind: entry.kind, values: [], options: undefined };
  });
}

/**
 * "It should be blank" / "Ask me next time" on a prepared application: the remembered answer is taken out, so the next
 * run cannot type it back, and the field is the user's again. False when the application is not theirs or not prepared.
 */
export async function clearPreparedAnswer(
  db: Db,
  userId: string,
  applicationId: string,
  input: { label: string; note: string },
  keyring: EeoKeyring | null,
): Promise<boolean> {
  if (!keyring) return false;
  return db.transaction(async (tx) => {
    const [app] = await tx
      .select({ attempt: applications.attemptCount })
      .from(applications)
      .where(and(eq(applications.id, applicationId), eq(applications.userId, userId), eq(applications.status, "FAILED"), eq(applications.failureCode, "PREPARED")))
      .for("update");
    const mine = and(eq(preparedApplications.applicationId, applicationId), eq(preparedApplications.userId, userId));
    const [row] = await tx.select().from(preparedApplications).where(mine);
    const report = app && row ? await getRunReport(tx, userId, applicationId, keyring) : null;
    if (!app || !row || !report?.readable) return false;
    const { needsYou, ai, filled, autoAck, skipped } = report.view;
    const entries = [...needsYou, ...ai, ...filled, ...autoAck, ...skipped];
    const entry = entries.find((e) => e.label === input.label);
    if (!entry) return false;
    const before = row.answers === null ? [] : decryptPrepared(row.answers, { userId, applicationId }, keyring);
    if (!before) return false;
    const key = normalizeLabel(entry.label);
    await tx
      .update(preparedApplications)
      .set({
        answers: encryptPrepared(before.filter((a) => a.labelKey !== key), { userId, applicationId }, keyring),
        needs: entry.required ? [...new Set([...row.needs, entry.label])].slice(0, 20) : row.needs.filter((n) => n !== entry.label),
        humanTouched: true,
        autoEligible: false,
        createdAt: new Date(),
      })
      .where(mine);
    const cleared = reportEntry({
      label: entry.wording ?? entry.label, kind: entry.kind, required: entry.required, outcome: entry.required ? "NEEDS_YOU" : "SKIPPED",
      source: "none", options: entry.options, note: input.note,
    });
    await saveRunReport(tx, { userId, applicationId, attempt: app.attempt, entries: entries.map((e) => (e === entry ? cleared : e)) }, keyring);
    await deleteProof(tx, userId, applicationId);
    return true;
  });
}
