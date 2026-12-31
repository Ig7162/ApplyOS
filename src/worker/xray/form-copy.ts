/**
 * Keeps one sanitized copy of the blank form a look-only visit just read (domain/form-copy.ts). Read-only, through the
 * look's own allowlisted page: no click, key or navigation. Diagnostics only: it never throws and never affects the look.
 */
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { saveFormCopy } from "@/db/form-copies";
import { applications, candidateProfiles } from "@/db/schema";
import { loadSetupInput } from "@/db/setup-answers";
import { applicationPreferencesSchema, commonAnswersSchema, resumeDataSchema } from "@/db/types";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import { scrubber, type KnownValues } from "@/domain/failure-snapshot";
import { knownValues } from "@/domain/failure-snapshot-known";
import { atsOfHost, formCopyFields, hostFamily, sanitizeFormCopy, type FormCopyField } from "@/domain/form-copy";
import { isSignInHost } from "@/domain/sign-in-page";
import { neverRead } from "@/domain/xray";
import type { EeoKeyring } from "@/lib/eeo-crypto";
import { visibleChallenge } from "../automation/greenhouse/enumerate";
import { installNameShim } from "../automation/greenhouse-filler";
import { isForbidden } from "../automation/generic/urls";
import type { PageLike } from "../automation/types";
import { captureFormCopy } from "./form-copy-page";
import type { LookResult } from "./look";
import { lookOnly } from "./look-page";

const MAX_NODES = 12_000;

export interface KeptApp {
  id: string;
  userId: string;
}

export type KeepForm = (page: PageLike, app: KeptApp, result: LookResult) => Promise<void>;

/** Only a form page the look reached: a sign-in, CAPTCHA, block or privacy notice ends the look with a code. */
export const worthKeeping = (result: LookResult): boolean =>
  result.code === null && (result.coverage === "complete" || result.coverage === "first_page") && result.questions.length > 0;

export const signatureOf = (fields: readonly FormCopyField[]): string =>
  createHash("sha256").update(JSON.stringify(fields.map((f) => [f.label.toLowerCase(), f.kind, f.required]))).digest("hex");

/** The sanitized page, or null when it may not be copied. Also used by the seed script. */
export async function copyFormPage(real: PageLike, known: KnownValues): Promise<{ html: string; host: string } | null> {
  const url = real.url();
  if (neverRead(url) || isForbidden(url) || isSignInHost(url)) return null;
  const { page } = lookOnly(real);
  await page.evaluate(installNameShim, undefined);
  if (await page.evaluate(visibleChallenge, undefined)) return null;
  const html = sanitizeFormCopy(await page.evaluate(captureFormCopy, { maxNodes: MAX_NODES }), known);
  return html === null ? null : { html, host: new URL(url).hostname.toLowerCase() };
}

async function candidateValues(db: Db, app: KeptApp, keyring: EeoKeyring | null): Promise<KnownValues | null> {
  const [row] = await db
    .select({ resumeData: candidateProfiles.resumeData, preferences: candidateProfiles.preferences, commonAnswers: candidateProfiles.commonAnswers })
    .from(applications)
    .innerJoin(candidateProfiles, eq(candidateProfiles.id, applications.candidateProfileId))
    .where(eq(applications.id, app.id));
  const resume = resumeDataSchema.safeParse(row?.resumeData);
  // Without the candidate's details the scrub could not be trusted, so nothing is kept.
  if (!row || !resume.success) return null;
  const prefs = applicationPreferencesSchema.safeParse(row.preferences);
  const common = commonAnswersSchema.safeParse(row.commonAnswers);
  const setup = await loadSetupInput(db, app.userId, keyring);
  return knownValues(resume.data, buildCandidateAnswers(resume.data, prefs.success ? prefs.data : {}, common.success ? common.data : undefined, setup));
}

export function createFormKeeper(d: { db: Db; keyring: EeoKeyring | null; log: { info(o: object, m: string): void; warn(o: object, m: string): void } }): KeepForm {
  return async (page, app, result) => {
    if (!worthKeeping(result)) return;
    try {
      const known = await candidateValues(d.db, app, d.keyring);
      if (!known) return;
      const copy = await copyFormPage(page, known);
      if (!copy) return;
      // The wording is kept beside the page, so it is scrubbed like the page.
      const scrub = scrubber(known);
      const fields = formCopyFields(result.questions).map((f) => ({ ...f, label: scrub(f.label, 2000) }));
      const ats = atsOfHost(copy.host);
      await saveFormCopy(d.db, app.userId, { ats, host: copy.host, hostFamily: hostFamily(copy.host), signature: signatureOf(fields), fields, html: copy.html });
      // Counts only: never the page, its address or its wording.
      d.log.info({ applicationId: app.id, ats, fields: fields.length, bytes: copy.html.length }, "xray.form_copied");
    } catch (e) {
      d.log.warn({ applicationId: app.id, errName: e instanceof Error ? e.name : "unknown" }, "xray.form_copy_failed");
    }
  };
}
