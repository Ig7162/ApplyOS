import { reportLabelKey } from "@/domain/fill-recheck";
import type { FillReportEntry } from "@/domain/fill-report";
import { knownText } from "@/domain/visual-check";
import type { FormFiller } from "../types";
import { createEyes } from "./eyes";

/** Gives a filler run its Eyes, and marks what was filled with their help for the user to check. */
export function withEyes(filler: FormFiller, options: { vision: boolean }): FormFiller {
  return {
    ...filler,
    run: (ctx) => {
      const { profile, report } = ctx;
      /** What has been reported, so that a doubt raised later can be added to it (the AI's answers go in early). */
      const sent = new Map<string, FillReportEntry>();
      const eyes = createEyes({
        flagged: (label) => {
          const entry = sent.get(reportLabelKey(label));
          if (entry && entry.flag !== "check" && /^(FILLED|AI_FILLED|AI_DRAFT)$/.test(entry.outcome)) report?.({ ...entry, flag: "check" });
        },
        page: ctx.page,
        signal: ctx.signal,
        log: ctx.log ?? (() => undefined),
        known: knownText(profile.fullName, profile.email, profile.answers, ctx.eeo ?? null, profile.resume?.name),
        ...(options.vision ? { ai: ctx.ai } : {}),
      });
      return filler.run({ ...ctx, eyes, ...(report
          ? {
              report: (entry: FillReportEntry) => {
                sent.set(reportLabelKey(entry.label), entry);
                report(eyes.helped(entry.label) ? { ...entry, flag: "check" } : entry);
              },
            }
          : {}) });
    },
  };
}
