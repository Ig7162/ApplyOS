import "server-only";
import { env } from "./env";
import { createJinaFetcher, type PostingFetcher } from "./job-posting-fetcher";

const g = globalThis as unknown as { applyosPostingFetcher?: PostingFetcher };

/** Null when JOB_POSTING_FETCH=false. Sending a job link to a third party is opt-out-able for the whole app. */
export function getPostingFetcher(): PostingFetcher | null {
  if (!env.JOB_POSTING_FETCH) return null;
  g.applyosPostingFetcher ??= createJinaFetcher({ apiKey: env.JINA_API_KEY });
  return g.applyosPostingFetcher;
}
