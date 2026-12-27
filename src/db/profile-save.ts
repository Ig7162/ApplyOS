/**
 * "Save this for next time?" against the user's own profile. Every function takes the `userId` of verifySession() and
 * the report that user owns. Nothing here runs without the user's tick, and no value is logged.
 */
import type { Db } from "@/db/application-transitions";
import { listLearnedAnswers } from "@/db/learned-answers";
import { compatible } from "@/domain/learned-answers";
import { getRunReport } from "@/db/run-reports";
import { loadSetupView, saveEmployerDetails, saveResumeFact, saveSetupAnswer } from "@/db/setup-answers";
import { commonAnswersSchema } from "@/db/types";
import type { FillReportEntry } from "@/domain/fill-report";
import { degreeName, normalizeLabel } from "@/domain/form-field-mapping";
import { currentValue, planSave, saveTargetFor, targetName, type SaveSources } from "@/domain/profile-save";
import { catalogEntry, parseSetupAnswer, savedValue } from "@/domain/setup-catalog";
import type { EeoKeyring } from "@/lib/eeo-crypto";

/** Present = it can be saved. `gap` = the profile holds nothing there yet. */
export type SaveOffers = Record<string, { gap: boolean }>;

export async function loadSaveSources(db: Db, userId: string, keyring: EeoKeyring | null): Promise<SaveSources | null> {
  const view = await loadSetupView(db, userId, keyring);
  const { resume } = view.sources;
  if (!resume) return null;
  return { ...view.sources, resume, common: view.sources.common ?? commonAnswersSchema.parse({}), grants: view.grants };
}

export async function loadSaveOffers(db: Db, userId: string, entries: readonly FillReportEntry[], keyring: EeoKeyring | null): Promise<SaveOffers> {
  const open = entries.filter((e) => e.outcome === "NEEDS_YOU" || e.outcome === "FAILED");
  if (open.length === 0) return {};
  const sources = await loadSaveSources(db, userId, keyring);
  if (!sources) return {};
  return Object.fromEntries(
    open.flatMap((e) => {
      const target = saveTargetFor(e, entries, sources);
      return target ? [[e.label, { gap: currentValue(target, sources) === null }] as const] : [];
    }),
  );
}

export type ProfileSaveResult =
  | { status: "saved" }
  /** Something else is saved there: ask, then call again with `replace`. */
  | { status: "replace"; name: string; current: string }
  | { status: "unsaved"; error: string };

const NOT_HERE: ProfileSaveResult = { status: "unsaved", error: "Not saved: add this one on your profile or on Setup." };

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * "My saved answer is out of date": what is saved where this answer came from, for the old -> new confirm. A learned
 * answer for a past answer, else the profile or /setup place the answer belongs in. Null = nowhere to update.
 */
export async function peekSaved(
  db: Db,
  userId: string,
  keyring: EeoKeyring | null,
  input: { applicationId: string; label: string; values: readonly string[] },
): Promise<{ store: "profile" | "learned"; name: string; current: string } | null> {
  const report = await getRunReport(db, userId, input.applicationId, keyring);
  if (!report?.readable) return null;
  const { needsYou, ai, filled, autoAck, skipped } = report.view;
  const entries = [...needsYou, ...ai, ...filled, ...autoAck, ...skipped];
  const entry = entries.find((e) => e.label === input.label);
  if (!entry) return null;
  if (entry.source === "past_answer") {
    const key = normalizeLabel(entry.label);
    const saved = (await listLearnedAnswers(db, userId)).find((a) => a.labelKey === key && compatible(a.kind, entry.kind));
    return saved ? { store: "learned", name: "answer", current: saved.values.join(", ") } : null;
  }
  if (entry.source !== "profile" && entry.source !== "saved_answer") return null;
  const sources = await loadSaveSources(db, userId, keyring);
  if (!sources) return null;
  const target = saveTargetFor(entry, entries, sources);
  if (!target || !planSave(entry, target, input.values, sources)) return null;
  return { store: "profile", name: targetName(target), current: currentValue(target, sources) ?? "nothing" };
}

export async function saveForNextTime(
  db: Db,
  userId: string,
  keyring: EeoKeyring | null,
  input: { applicationId: string; label: string; values: readonly string[]; replace: boolean },
): Promise<ProfileSaveResult> {
  const report = await getRunReport(db, userId, input.applicationId, keyring);
  if (!report?.readable) return NOT_HERE;
  const { needsYou, ai, filled, autoAck, skipped } = report.view;
  const entries = [...needsYou, ...ai, ...filled, ...autoAck, ...skipped];
  const entry = entries.find((e) => e.label === input.label) ?? entries.find((e) => normalizeLabel(e.label) === normalizeLabel(input.label));
  const sources = await loadSaveSources(db, userId, keyring);
  if (!entry || !sources) return NOT_HERE;
  const target = saveTargetFor(entry, entries, sources);
  const write = target ? planSave(entry, target, input.values, sources) : null;
  if (!write) return NOT_HERE;
  const to = write.target;

  if (to.store === "setup") {
    const changes = (write.setup ?? []).filter((w) => {
      const item = catalogEntry(w.id)!;
      const before = savedValue(item, sources);
      const after = parseSetupAnswer(item, [w.posted]);
      return !before || !after.ok || !same(before.values.join(", "), typeof after.value === "boolean" ? (after.value ? "yes" : "no") : String(after.value));
    });
    const differs = changes.map((w) => savedValue(catalogEntry(w.id)!, sources)).find((v) => v !== null);
    if (differs && !input.replace) return { status: "replace", name: targetName(to), current: differs.values.join(", ") };
    for (const w of changes) {
      const done = await saveSetupAnswer(db, userId, w.id, [w.posted], keyring);
      if (!done.ok) return { status: "unsaved", error: done.error };
    }
    return { status: "saved" };
  }

  const current = currentValue(to, sources);
  if (current !== null && same(current, write.value)) return { status: "saved" };
  // Naming the degree the saved level stood for refines it: nothing is being replaced.
  const refines = to.store === "degree" && current !== null && !degreeName(current);
  if (current !== null && !input.replace && !refines) return { status: "replace", name: targetName(to), current };
  if (to.store === "employer") {
    const before = sources.facts.employers.find((e) => e.key === to.key);
    const posted = Object.fromEntries(Object.entries(before ?? {}).filter((x): x is [string, string] => typeof x[1] === "string" && x[0] !== "key"));
    const done = await saveEmployerDetails(db, userId, to.key, { ...posted, [to.field]: write.value });
    return done.ok ? { status: "saved" } : { status: "unsaved", error: done.error };
  }
  const saved = await saveResumeFact(
    db, userId,
    to.store === "postalCode" ? { field: "postalCode", value: write.value } : { field: to.store === "eduDate" ? to.which : to.store, education: to.education, value: write.value },
  );
  return saved ? { status: "saved" } : NOT_HERE;
}
