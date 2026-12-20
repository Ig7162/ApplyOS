import { and, eq } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { createOutreachDraft } from "@/db/outreach-transitions";
import { applications, candidateProfiles, type OutreachDraft } from "@/db/schema";
import { cleanPostingText, isUsablePosting, jinaReaderUrl, postingTargetUrl, type PostingStatus } from "@/domain/job-posting";
import type { PostingFetcher } from "@/lib/job-posting-fetcher";
import { resumeDataSchema } from "@/db/types";
import {
  buildOutreachPrompt,
  GenerationError,
  generateOutreachInputSchema,
  parseGeneratedOutreach,
  PROMPT_VERSION,
} from "@/domain/outreach-generation";
import type { OutreachModel } from "@/lib/outreach-model";

interface ResolvedPosting {
  text: string | undefined;
  status: PostingStatus;
}

/** Pasted text wins. Otherwise, if asked, read the application's link. Any failure just means "no posting". */
async function resolvePosting(
  input: { postingText?: string | undefined; fetchPosting: boolean },
  jobUrl: string,
  fetcher: PostingFetcher | null,
): Promise<ResolvedPosting> {
  if (input.postingText !== undefined) {
    const pasted = cleanPostingText(input.postingText);
    if (pasted.length > 0) return { text: pasted, status: "PASTED" };
  }
  if (!input.fetchPosting || !fetcher) return { text: undefined, status: "NOT_REQUESTED" };

  const target = postingTargetUrl(jobUrl);
  if (!target.ok) {
    return { text: undefined, status: target.reason === "BLOCKED_SITE" ? "SKIPPED_BLOCKED_SITE" : "UNAVAILABLE" };
  }
  try {
    const text = cleanPostingText(await fetcher.fetchText(jinaReaderUrl(target.target)));
    return isUsablePosting(text) ? { text, status: "FETCHED" } : { text: undefined, status: "UNAVAILABLE" };
  } catch {
    return { text: undefined, status: "UNAVAILABLE" };
  }
}

export interface GeneratedOutreachResult {
  draft: OutreachDraft;
  posting: PostingStatus;
}

/**
 * Writes a DRAFT for one application. The draft goes through the same review and approval as any other: nothing is
 * sent. Reads only the resume (explicit columns, owner-scoped), never EEO answers or preferences, and never logs text.
 */
export async function generateOutreachDraft(
  db: Db,
  model: OutreachModel,
  userId: string,
  input: unknown,
  fetcher: PostingFetcher | null = null,
): Promise<GeneratedOutreachResult> {
  const data = generateOutreachInputSchema.parse(input);

  const [row] = await db
    .select({
      company: applications.company,
      role: applications.role,
      jobUrl: applications.jobUrl,
      resumeData: candidateProfiles.resumeData,
    })
    .from(applications)
    .innerJoin(candidateProfiles, eq(candidateProfiles.id, applications.candidateProfileId))
    .where(
      and(
        eq(applications.id, data.applicationId),
        eq(applications.userId, userId),
        eq(candidateProfiles.userId, userId),
      ),
    )
    .limit(1);
  if (!row) throw new GenerationError("NOT_FOUND", "Application not found");

  const resume = resumeDataSchema.safeParse(row.resumeData);
  if (!resume.success) throw new GenerationError("INCOMPLETE_PROFILE", "The profile resume is incomplete");

  const posting = await resolvePosting(data, row.jobUrl, fetcher);

  const prompt = buildOutreachPrompt({
    resume: resume.data,
    company: row.company,
    role: row.role,
    recruiterName: data.recruiterName,
    channel: data.channel,
    note: data.note,
    postingText: posting.text,
  });

  let raw: unknown;
  try {
    raw = await model.generate(prompt);
  } catch (err) {
    if (err instanceof GenerationError) throw err;
    throw new GenerationError("MODEL_FAILED", "The model request failed");
  }
  const generated = parseGeneratedOutreach(data.channel, raw);

  const draft = await createOutreachDraft(db, userId, "SYSTEM", {
    applicationId: data.applicationId,
    channel: data.channel,
    recruiterName: data.recruiterName,
    ...(data.recruiterEmail ? { recruiterEmail: data.recruiterEmail } : {}),
    ...(data.recruiterLinkedinUrl ? { recruiterLinkedinUrl: data.recruiterLinkedinUrl } : {}),
    ...(generated.subject ? { subject: generated.subject } : {}),
    generatedMessage: generated.message,
    model: model.modelName,
    promptVersion: PROMPT_VERSION,
  });
  return { draft, posting: posting.status };
}
