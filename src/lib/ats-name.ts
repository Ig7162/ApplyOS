import { detectAts } from "@/domain/job-url";

const NAME: Readonly<Record<string, string>> = { greenhouse: "Greenhouse", lever: "Lever", ashby: "Ashby", workday: "Workday" };

/** "Greenhouse", or null for a job link no adapter is named for. */
export const atsName = (jobUrl: string | undefined): string | null =>
  jobUrl && URL.canParse(jobUrl) ? (NAME[detectAts(new URL(jobUrl)) ?? ""] ?? null) : null;
