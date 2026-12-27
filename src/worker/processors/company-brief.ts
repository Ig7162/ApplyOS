import type { Job } from "bullmq";
import type { Logger } from "pino";
import type { Db } from "@/db/application-transitions";
import { getBriefSubject } from "@/db/company-brief";
import { buildAiContext, knownFacts } from "@/domain/ai-answer";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import {
  acceptBrief, BRIEF_MAX_TOKENS, buildBriefMessages, cleanPageText, companyReaderUrl, deriveCompanyHost, evidenceList,
  PAGE_PATHS, type BriefSources, type PageKind,
} from "@/domain/company-brief";
import { cleanPostingText, jinaReaderUrl, postingTargetUrl, realPosting } from "@/domain/job-posting";
import { readCompany, writeBrief, writeCompany, type BriefRedis } from "@/lib/company-brief-store";
import type { PostingFetcher } from "@/lib/job-posting-fetcher";
import { companyBriefPayload } from "@/queue/company-brief";
import type { AiRuntime } from "../ai/session";

export interface BriefDeps {
  db: Db;
  redis: BriefRedis;
  /** Null = no AI provider configured. */
  ai: AiRuntime | null;
  /** Null = JOB_POSTING_FETCH=false: only the captured posting is used. */
  fetcher: PostingFetcher | null;
  log: Logger;
  signal?: AbortSignal;
}

/** Failures are a short code for the card. Page text, prompts, replies and briefs are never logged or stored in the DB. */
export async function processCompanyBrief(job: Pick<Job, "data">, d: BriefDeps): Promise<void> {
  const { userId, applicationId } = companyBriefPayload.parse(job.data);
  const fail = async (code: string) => {
    d.log.warn({ applicationId, code }, "brief.failed");
    await writeBrief(d.redis, userId, applicationId, { state: "FAILED", code });
  };
  try {
    const subject = await getBriefSubject(d.db, userId, applicationId);
    if (!subject) return;
    if (!d.ai) return await fail("NOT_CONFIGURED");
    const read = async (url: string) => {
      try {
        return (await d.fetcher?.fetchText(url)) ?? "";
      } catch {
        return ""; // an unreadable page is just a missing source
      }
    };

    let posting = realPosting(subject.posting, subject.company);
    const target = postingTargetUrl(subject.jobUrl);
    if (!posting && d.fetcher && target.ok) posting = realPosting(cleanPostingText(await read(jinaReaderUrl(target.target))), subject.company);

    const host = deriveCompanyHost({ ...subject, posting });
    const known = host ? await readCompany(d.redis, userId, host) : null;
    const pages: BriefSources["pages"] = {};
    if (host && !known && d.fetcher) {
      await Promise.all(
        (Object.keys(PAGE_PATHS) as PageKind[]).map(async (kind) => {
          const text = cleanPageText(await read(companyReaderUrl(host, kind)), kind);
          // A missing page often serves the homepage again.
          if (text) pages[kind] = text;
        }),
      );
      for (const kind of ["about", "blog", "news"] as const) if (pages[kind] === pages.home) delete pages[kind];
    }
    if (!posting && !known && Object.keys(pages).length === 0) return await fail("NO_SOURCES");

    const sources: BriefSources = { company: subject.company, role: subject.role, host, posting, pages, ...(known ? { known } : {}) };
    const resume = { schemaVersion: 1 as const, basics: subject.source.basics, work: [], education: [], skills: [], certifications: [], projects: [] };
    const answers = buildCandidateAnswers(resume, {});
    const session = d.ai.createSession(userId, buildAiContext({ resume, answers, job: { company: "", title: "" } }), knownFacts(answers));
    const signal = d.signal ?? new AbortController().signal;
    const reply = await session.ask("WRITE", buildBriefMessages(sources, evidenceList(subject.source)), BRIEF_MAX_TOKENS, signal, { interactive: true, timeoutMs: 30_000 });
    if (!reply.ok) return await fail(`AI_${reply.code}`);
    const brief = acceptBrief(reply.text, sources, subject.source);
    if (!brief) return await fail("NOT_SUPPORTED_BY_SOURCES");
    // Shared with other applications at this company only when its own site was actually read.
    if (host && !known && Object.keys(pages).length > 0) await writeCompany(d.redis, userId, host, brief.company);
    await writeBrief(d.redis, userId, applicationId, { state: "DONE", ...brief, at: Date.now() });
  } catch (e) {
    d.log.error({ applicationId, errName: e instanceof Error ? e.name : "unknown" }, "brief.error");
    await writeBrief(d.redis, userId, applicationId, { state: "FAILED", code: "FAILED" });
  }
}
