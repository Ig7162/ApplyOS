/** What the live page's cover letter card shows. In demo mode it is masked here and nothing is editable. */
import type { Db } from "@/db/application-transitions";
import { getCoverLetter, getCoverSettings, type CoverFormState } from "@/db/cover-letters";
import { loadDemo } from "@/db/demo-mode";
import type { LetterIssue } from "@/domain/cover-letter";

export interface CoverView {
  readOnly: boolean;
  status: "DRAFT" | "APPROVED" | "REJECTED";
  version: number;
  /** Null until a draft exists. */
  text: string | null;
  issues: LetterIssue[];
  autoApproved: boolean;
  writing: boolean;
  failure: string | null;
  formState: CoverFormState | null;
}

const FAILURES: Record<string, string> = {
  TOO_MANY_TODAY: "You've reached today's limit of 20 cover letters.",
  TIMEOUT: "Writing took too long. Try again.",
  FAILED: "Couldn't write the letter. Try again.",
};
const STALLED_MS = 3 * 60_000;

/** Null = nothing to show: cover letters are off and there is none. `userId` must come from verifySession(). */
export async function loadCoverView(db: Db, userId: string, applicationId: string, now = Date.now()): Promise<CoverView | null> {
  const [row, settings, demo] = await Promise.all([getCoverLetter(db, userId, applicationId), getCoverSettings(db, userId), loadDemo(db, userId)]);
  if (settings.mode === "off" && !row?.content) return null;
  const stalled = row?.generation === "QUEUED" && now - row.updatedAt.getTime() > STALLED_MS;
  const view: CoverView = {
    readOnly: false,
    status: row?.status ?? "DRAFT",
    version: row?.version ?? 0,
    text: row?.content?.text ?? null,
    issues: row?.lint?.issues ?? [],
    autoApproved: row?.autoApproved ?? false,
    writing: row?.generation === "QUEUED" && !stalled,
    failure: stalled ? FAILURES.FAILED! : row?.generation && row.generation !== "QUEUED" ? (FAILURES[row.generation] ?? FAILURES.FAILED!) : null,
    formState: row?.formState ?? null,
  };
  // Findings quote sentences of the letter, so they are masked with it.
  return demo.on ? { ...demo.mask(view), readOnly: true } : view;
}
