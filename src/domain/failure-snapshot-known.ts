import type { ResumeData } from "@/db/types";
import type { CandidateAnswers } from "./candidate-answers";
import type { KnownValues } from "./failure-snapshot";

/** What a failure snapshot must never hold. School and degree names are left out: they are option text on any form. */
export function knownValues(resume: ResumeData, answers: CandidateAnswers): KnownValues {
  const { basics } = resume;
  const present = (values: Array<string | undefined | null>): string[] => values.filter((v): v is string => !!v && v.trim() !== "");
  return {
    identity: present([
      basics.fullName,
      ...basics.fullName.split(/\s+/),
      basics.email,
      basics.email.split("@")[0],
      basics.phone,
      answers.phone,
      answers.postalCode,
      answers.addressLine1,
      answers.addressLine2,
      answers.county,
      answers.linkedinUrl,
      answers.githubUrl,
      answers.portfolioUrl,
      answers.websiteUrl,
      ...basics.links.map((l) => l.url),
      answers.currentCompany,
      answers.currentTitle,
      ...resume.work.map((w) => w.company),
    ]),
    place: present([basics.location.city, answers.city]),
  };
}
