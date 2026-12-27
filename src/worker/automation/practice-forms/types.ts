/**
 * Practice forms: the questions of real, public job postings (labels, options, which are required), typed in by hand and
 * put on this repo's fake pages, so every filler change can be scored without a browser, a network or a real company's
 * form. They are NOT copies of a page: markup, uploads being read and live suggestions are the fakes' imitation.
 */

export type PracticeSite = "greenhouse" | "lever" | "ashby";

export type PracticeKind =
  | "text" | "textarea" | "email" | "tel" | "url" | "select" | "combobox" | "radio" | "checkboxes" | "checkbox" | "yesno" | "date" | "file" | "location";

export interface PracticeQuestion {
  label: string;
  kind: PracticeKind;
  required: boolean;
  options?: readonly string[];
  help?: string;
  /** In the page's voluntary self-identification section. */
  eeo?: true;
  /** The real list only opens on the page and was not read: these options are our guess. */
  assumed?: true;
  /** The made-up candidate's saved answers settle this. Every value the form ends up with must be one of these. */
  want?: readonly string[];
  /** Nothing saved settles it: "essay" may be drafted by the AI step, "fact" is only the candidate's to say. */
  yours?: "essay" | "fact";
  /** With `yours`: values that are also right if the filler puts them. */
  ok?: readonly string[];
}

export interface PracticeForm {
  site: PracticeSite;
  /** Whose posting the questions come from. */
  company: string;
  /** When they were read. */
  read: string;
  /** The job is outside the United States (a real run reads that from the posting). */
  abroad?: true;
  /** True when some long wordings were shortened by the tool that read the page. */
  paraphrased?: true;
  questions: readonly PracticeQuestion[];
}

type Extra = Omit<PracticeQuestion, "label" | "kind" | "required">;
export const must = (kind: PracticeKind, label: string, extra: Extra = {}): PracticeQuestion => ({ kind, label, required: true, ...extra });
export const may = (kind: PracticeKind, label: string, extra: Extra = {}): PracticeQuestion => ({ kind, label, required: false, ...extra });

export const YES_NO = ["Yes", "No"] as const;
/** A Yes / No question with one right answer. */
export const yes = { options: YES_NO, want: ["Yes"] } as const;
export const no = { options: YES_NO, want: ["No"] } as const;
/** A Yes / No question only the candidate can answer. */
export const ask = { options: YES_NO, yours: "fact" } as const;
export const essay = { yours: "essay" } as const;
export const fact = { yours: "fact" } as const;
export const STATES = [
  "Alabama", "Alaska", "Arizona", "Arkansas", "California", "Colorado", "Connecticut", "Delaware", "Florida", "Georgia", "Hawaii", "Idaho", "Illinois", "Indiana", "Iowa", "Kansas", "Kentucky", "Louisiana", "Maine", "Maryland",
  "Massachusetts", "Michigan", "Minnesota", "Mississippi", "Missouri", "Montana", "Nebraska", "Nevada", "New Hampshire", "New Jersey", "New Mexico", "New York", "North Carolina", "North Dakota", "Ohio", "Oklahoma", "Oregon",
  "Pennsylvania", "Rhode Island", "South Carolina", "South Dakota", "Tennessee", "Texas", "Utah", "Vermont", "Virginia", "Washington", "West Virginia", "Wisconsin", "Wyoming",
] as const;
