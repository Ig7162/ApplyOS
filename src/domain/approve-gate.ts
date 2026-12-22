/** Why "Approve" is disabled, or null when it may be pressed. Lint errors are checked by the server on approval. */
export function approveBlockedReason(input: { status: "DRAFT" | "APPROVED" | "REJECTED"; previewed: boolean; unsaved: boolean }): string | null {
  // The preview shows what is saved, so approving unsaved edits would approve a PDF nobody has seen.
  if (input.unsaved) return "Save your edits and preview the PDF before approving";
  if (input.status !== "APPROVED" && !input.previewed) return "Preview the PDF before approving";
  return null;
}
