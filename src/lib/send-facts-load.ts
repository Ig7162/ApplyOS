/** What the sheet before Submit names, from the answers on the form. Pure. */
import { attachedResume, resumeLine } from "@/domain/answer-source";
import { allEntries } from "@/domain/fill-report";
import type { SendFacts } from "@/domain/send-facts";
import type { RunReport } from "@/db/run-reports";

export function sendFactsOf(report: RunReport | null, changed?: number): SendFacts {
  if (!report?.readable) return {};
  const on = attachedResume(allEntries(report.view));
  return {
    resume: !on ? null : on.file ? resumeLine(on.file) : undefined,
    ai: report.view.ai.length,
    toCheck: allEntries(report.view).filter((e) => e.flag === "check").length,
    ...(changed ? { changed } : {}),
  };
}
