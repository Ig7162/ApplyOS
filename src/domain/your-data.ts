/** What the "Your data" page says: plain facts about what is kept, who can read it and what leaves the server. Pure. */

export interface DataCounts {
  savedAnswers: number;
  applications: number;
  /** Tailored resumes and cover letters, plus the uploaded resume. */
  documents: number;
  contacts: number;
  workdayAccounts: number;
  sentRecords: number;
  mailConnected: boolean;
}

export interface StoredItem {
  what: string;
  detail: string;
  /** Encrypted in the database. Whoever holds the server also holds the key. */
  encrypted: boolean;
}

const some = (n: number, one: string, many = `${one}s`) => (n === 0 ? `No ${many} yet.` : `${n} ${n === 1 ? one : many}.`);

/** With `null` (the public privacy page) each line says what is kept without counting anyone's. */
export function storedItems(c: DataCounts | null): StoredItem[] {
  const counted = (n: (c: DataCounts) => number, one: string, general: string, many?: string) => (c ? some(n(c), one, many) : general);
  return [
    { what: "Your profile", detail: "Name, email, phone, work, school, skills, and pay and work permit answers.", encrypted: false },
    { what: "Resumes and cover letters", detail: counted((c) => c.documents, "file", "The files you upload and the ones written for a job."), encrypted: false },
    { what: "Answers you typed on past forms", detail: counted((c) => c.savedAnswers, "answer", "Reused on later forms. You can edit or delete them."), encrypted: false },
    {
      what: "Applications",
      detail: `${c ? `${some(c.applications, "job", "jobs")} ` : ""}The company, role, link, what happened, and your notes and tags.`,
      encrypted: false,
    },
    {
      what: "What you sent to each company",
      detail: `${c ? `${some(c.sentRecords, "record")} ` : ""}The answers, resume and job post, until you delete them. The answers are encrypted; the resume and post are not.`,
      encrypted: true,
    },
    { what: "Pictures of filled forms", detail: "Deleted after 90 days at most.", encrypted: false },
    { what: "People you added and messages to them", detail: counted((c) => c.contacts, "person", "Contacts, recruiter details and drafts.", "people"), encrypted: false },
    { what: "What was filled on each form", detail: "Deleted after 30 days.", encrypted: true },
    { what: "Gender, race, veteran and disability answers", detail: "Only what you chose to save.", encrypted: true },
    { what: "Street address and other private setup answers", detail: "Only what you chose to save.", encrypted: true },
    { what: "Job-site passwords", detail: counted((c) => c.workdayAccounts, "account", "For accounts ApplyOS made for you on job sites."), encrypted: true },
    { what: "Gmail app password", detail: c ? (c.mailConnected ? "Connected." : "Not connected.") : "Only if you connect your inbox.", encrypted: true },
  ];
}

/** Every company this server may send text to. The names a person knows, not the setting's. */
export interface AiCompany {
  name: string;
  why: string;
}

export function aiCompanies(set: { groq: boolean; gemini: boolean; openrouter: boolean; anthropic: boolean; ownModel: boolean }): AiCompany[] {
  const filling = "Form answers, resumes and letters.";
  return [
    ...(set.groq ? [{ name: "Groq", why: filling }] : []),
    ...(set.gemini ? [{ name: "Google Gemini", why: filling }] : []),
    ...(set.openrouter ? [{ name: "OpenRouter", why: `${filling} It passes them on to the company that runs the model.` }] : []),
    ...(set.anthropic ? [{ name: "Anthropic", why: "Outreach drafts, when you ask for one." }] : []),
    ...(set.ownModel ? [{ name: "A model run by this server's owner", why: `${filling} Not an outside company.` }] : []),
  ];
}

export const SENT_TO_AI = "Your name, city and state, work, school, skills, projects, links and common answers, with the job's description. Text you wrote yourself is sent as you wrote it.";
export const NEVER_SENT_TO_AI = "The email, phone, street address and pay in your profile, your gender, race, veteran and disability answers, and any password.";

export interface LeavesServer {
  to: string;
  what: string;
}

export function otherRecipients(set: { fieldPictures: boolean; jobReader: boolean; mailConnected: boolean; resetMail: boolean }): LeavesServer[] {
  return [
    { to: "The job's site", what: "Your answers as they are typed into its form, and the whole application on Submit." },
    ...(set.fieldPictures ? [{ to: "Google", what: "A small picture of one form control when ApplyOS can't make it out, with your answers painted over." }] : []),
    ...(set.jobReader ? [{ to: "Jina Reader", what: "Links to jobs and company sites, to read their text. Nothing about you." }] : []),
    ...(set.mailConnected ? [{ to: "Gmail", what: "ApplyOS signs in to find the code or link a job site just sent you." }] : []),
    ...(set.resetMail ? [{ to: "The Gmail account of this server's owner", what: "Your email address and a one-time link, when you ask for a new password. That mail stays in their Sent folder." }] : []),
    { to: "TheirStack, a job search service", what: "If this server's owner set it up: the job titles, words to skip and states in saved searches, to find openings. Not your name or contact details." },
    { to: "Your phone's notification service", what: "Notifications, encrypted, if you turned them on." },
    { to: "People you write to", what: "Outreach emails, only the ones you approve." },
    { to: "The mail service this server's owner set up, if any", what: "Those outreach emails, and job alerts sent to you by email if you turn them on." },
    { to: "The ApplyOS project on GitHub", what: "If this server's owner turned it on: a nightly list of sites and questions that failed, without your answers." },
  ];
}

export const DELETED_WITH_ACCOUNT = [
  "Your profile, resumes, letters and saved answers",
  "Every application here, with its history and pictures",
  "Saved job-site and Gmail passwords",
  "People, notes, alerts and settings",
] as const;

export const NOT_DELETED = [
  "Applications companies already received",
  "Accounts made for you on job sites. Save those passwords first, or you'd have to reset them.",
  "The app password in your Google account, if you made one. Remove it there.",
  "Backup copies made by this server's owner. The standard ones last up to about a month. Copies sent to other storage can last longer.",
] as const;
