/** What the review screen needs of a draft. Built on the server from the owner's own row and profile. */
import type { TailoredRow } from "@/db/tailored-resumes";
import { verifyClaims, type Verification } from "@/domain/claim-verification";
import { withoutUndo } from "@/domain/draft-apply";
import { keywordPanel, type KeywordPanel } from "@/domain/keyword-panel";
import type { SourceResume } from "@/domain/resume-facts";
import type { LintReport } from "@/domain/resume-lint";
import { isCompanyName } from "@/domain/resume-terms";
import type { TailoredResume } from "@/domain/resume-tailor";

export interface DraftView {
  rowId: string;
  /** `updatedAt`: changes with every save. */
  version: number;
  status: "DRAFT" | "APPROVED" | "REJECTED";
  autoApproved: boolean;
  content: TailoredResume;
  /** The last change was an "Apply it" that can be taken back. */
  canUndo: boolean;
  lint: LintReport;
  panel: KeywordPanel;
  /** Where each number and technology comes from, checked against the current profile. */
  verification: Verification;
}

export function draftView(row: TailoredRow, source: SourceResume, company: string): DraftView {
  const notCompany = (list: string[]) => list.filter((k) => !isCompanyName(k, company));
  const { used, unused, missing } = row.lint.keywords;
  // Drafts saved before summaries were dropped may carry findings about one: nothing prints it.
  const issues = row.lint.issues.filter((i) => i.at !== "summary");
  return {
    rowId: row.id,
    version: row.updatedAt.getTime(),
    status: row.status,
    autoApproved: row.autoApproved,
    content: withoutUndo(row.content),
    canUndo: row.content.undo !== undefined,
    lint: { ...row.lint, issues },
    panel: keywordPanel(row.content, source, { used: notCompany(used), unused: notCompany(unused), missing: notCompany(missing) }),
    verification: verifyClaims(row.content, source, issues),
  };
}
