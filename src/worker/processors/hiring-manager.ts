import type { Job } from "bullmq";
import type { Logger } from "pino";
import type { Db } from "@/db/application-transitions";
import { getHiringSubject, type HiringSubject } from "@/db/hiring-manager";
import { createOutreachDraft } from "@/db/outreach-transitions";
import { buildAiContext, knownFacts } from "@/domain/ai-answer";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import { deriveCompanyHost } from "@/domain/company-brief";
import { draftEvidence, unsupportedClaim } from "@/domain/draft-claims";
import {
  acceptPeople, buildFindMessages, buildNoteMessages, FIND_MAX_TOKENS, namedInPosting, NOTE_MAX_TOKENS, NOTE_PROMPT_VERSION,
  peoplePageUrls, POSTING_SOURCE, preparePage, preparePosting, rankPeople, templateNote, type NoteInput, type SourceText,
} from "@/domain/hiring-manager";
import { realPosting } from "@/domain/job-posting";
import type { GeneratedOutreach } from "@/domain/outreach-generation";
import { parseReferralReply } from "@/domain/referral-draft";
import type { BriefRedis } from "@/lib/company-brief-store";
import { readFind, writeFind, writeNote } from "@/lib/hiring-manager-store";
import type { PostingFetcher } from "@/lib/job-posting-fetcher";
import { hiringFindPayload, hiringNotePayload } from "@/queue/hiring-manager";
import type { AiRuntime, AiSession } from "../ai/session";

export interface HiringDeps {
  db: Db;
  redis: BriefRedis;
  /** Null = no AI provider: only people the posting names outright, and template notes. */
  ai: AiRuntime | null;
  /** Null = JOB_POSTING_FETCH=false: only the captured posting is used. */
  fetcher: PostingFetcher | null;
  log: Logger;
  signal?: AbortSignal;
}

const ASK = { interactive: true as const, timeoutMs: 30_000 };

function session(ai: AiRuntime, userId: string, resume: NonNullable<HiringSubject["resume"]>, job: { company: string; title: string }): AiSession {
  const answers = buildCandidateAnswers(resume, {});
  return ai.createSession(userId, buildAiContext({ resume, answers, job }), knownFacts(answers));
}

const NO_RESUME = { schemaVersion: 1 as const, basics: { fullName: "", email: "", location: { country: "US" }, links: [] }, work: [], education: [], skills: [], certifications: [], projects: [] };

/** Logs hold ids, counts and codes only: never a name, a title, an address or page text. */
export async function processHiringFind(job: Pick<Job, "data">, d: HiringDeps): Promise<void> {
  const { userId, applicationId } = hiringFindPayload.parse(job.data);
  try {
    const subject = await getHiringSubject(d.db, userId, applicationId);
    if (!subject) return;
    const posting = realPosting(subject.posting, subject.company);
    const sources: SourceText[] = posting ? [{ source: POSTING_SOURCE, kind: "posting", text: preparePosting(posting) }] : [];

    const host = deriveCompanyHost({ ...subject, posting });
    if (host && d.fetcher) {
      const pages = await Promise.all(
        peoplePageUrls(host).map(async ({ kind, source, url }) => {
          try {
            return { kind, source, text: preparePage(await d.fetcher!.fetchText(url)) };
          } catch {
            return { kind, source, text: "" }; // an unreadable page is just a missing source
          }
        }),
      );
      // A missing page often serves the homepage again.
      const seen = new Set<string>();
      for (const page of pages) if (page.text && !seen.has(page.text)) sources.push((seen.add(page.text), page));
    }
    if (sources.length === 0) {
      d.log.warn({ applicationId, code: "NO_SOURCES" }, "hiring.find_failed");
      return await writeFind(d.redis, userId, applicationId, { state: "FAILED", code: "NO_SOURCES" });
    }

    const about = { company: subject.company, role: subject.role };
    const first = sources[0]!.kind === "posting" ? namedInPosting(sources[0]!, about) : [];
    let fromModel: ReturnType<typeof acceptPeople> = [];
    let code = "NOT_CONFIGURED";
    if (d.ai) {
      const s = session(d.ai, userId, subject.resume ?? NO_RESUME, { company: subject.company, title: subject.role });
      const reply = await s.ask("WRITE", buildFindMessages(about, sources), FIND_MAX_TOKENS, d.signal ?? new AbortController().signal, ASK);
      if (reply.ok) fromModel = acceptPeople(reply.text, sources, about);
      code = reply.ok ? "OK" : `AI_${reply.code}`;
    }
    const people = rankPeople([...first, ...fromModel]);
    d.log.info({ applicationId, sources: sources.length, found: people.length, code }, "hiring.found");
    // A failed model call with nothing to show is a failure to retry, not "nobody".
    if (!people.length && code.startsWith("AI_")) return await writeFind(d.redis, userId, applicationId, { state: "FAILED", code });
    await writeFind(d.redis, userId, applicationId, { state: "DONE", people });
  } catch (e) {
    d.log.error({ applicationId, errName: e instanceof Error ? e.name : "unknown" }, "hiring.find_error");
    await writeFind(d.redis, userId, applicationId, { state: "FAILED", code: "FAILED" });
  }
}

/** Creates an ordinary outreach DRAFT: the user reviews it, and nothing is sent without their approval. */
export async function processHiringNote(job: Pick<Job, "data">, d: HiringDeps): Promise<void> {
  const { userId, applicationId, request } = hiringNotePayload.parse(job.data);
  try {
    const subject = await getHiringSubject(d.db, userId, applicationId);
    const found = await readFind(d.redis, userId, applicationId);
    const person = found?.state === "DONE" ? found.people.find((p) => p.name === request.name) : undefined;
    if (!subject?.resume || !person) {
      d.log.warn({ applicationId, code: "GONE" }, "hiring.note_failed");
      return await writeNote(d.redis, userId, applicationId, "FAILED");
    }
    const input: NoteInput = {
      channel: request.channel,
      person: { firstName: person.name.split(" ")[0]!, title: person.title },
      company: subject.company,
      role: subject.role,
      applied: subject.applied,
      resume: subject.resume,
    };
    let draft: GeneratedOutreach | null = null;
    let model: string | undefined;
    if (d.ai) {
      const jobName = { company: subject.company, title: subject.role };
      const evidence = draftEvidence(subject.resume);
      const s = session(d.ai, userId, subject.resume, jobName);
      for (let attempt = 0; attempt < 2 && !draft; attempt++) {
        const reply = await s.ask("WRITE", buildNoteMessages(input), NOTE_MAX_TOKENS, d.signal ?? new AbortController().signal, ASK);
        if (!reply.ok) break;
        const parsed = parseReferralReply(request.channel, reply.text);
        const claims = parsed && `${parsed.subject ?? ""}\n${parsed.message}`.split(person.title).join(" ");
        const invented = !subject.applied && /\b(applied|submitted (my|an) application)\b/i.test(claims ?? "");
        if (parsed && !invented && !unsupportedClaim(claims!, evidence, jobName)) {
          draft = parsed;
          model = reply.provider;
        }
      }
    }
    draft ??= templateNote(input);
    await createOutreachDraft(d.db, userId, model ? "WORKER" : "SYSTEM", {
      applicationId,
      channel: request.channel,
      recruiterName: person.name,
      ...(request.channel === "EMAIL" ? { recruiterEmail: request.email } : { recruiterLinkedinUrl: request.linkedinUrl }),
      ...(draft.subject ? { subject: draft.subject } : {}),
      generatedMessage: draft.message,
      ...(model ? { model } : {}),
      promptVersion: NOTE_PROMPT_VERSION,
    });
    d.log.info({ applicationId, code: model ? "AI" : "TEMPLATE" }, "hiring.drafted");
    await writeNote(d.redis, userId, applicationId, "DONE");
  } catch (e) {
    d.log.error({ applicationId, errName: e instanceof Error ? e.name : "unknown" }, "hiring.note_error");
    await writeNote(d.redis, userId, applicationId, "FAILED");
  }
}
