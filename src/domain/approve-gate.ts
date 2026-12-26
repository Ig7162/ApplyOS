/** Why "Approve" is disabled, or null when it may be pressed. The server checks lint errors again on approval. */
export function approveBlockedReason(input: { status: "DRAFT" | "APPROVED" | "REJECTED"; previewed: boolean; unsaved: boolean; errors?: number; placeholders?: number }): string | null {
  if (input.unsaved) return "Wait for your edits to be saved";
  // A placeholder would be printed as written, so it can never be confirmed away.
  if (input.placeholders) return "Replace the placeholder first: it would be printed exactly as written";
  if (input.errors) return `Fix or confirm ${input.errors} ${input.errors === 1 ? "error" : "errors"} first`;
  // The preview shows what is saved, so approving unsaved edits (above) would approve a PDF nobody has seen.
  if (input.status !== "APPROVED" && !input.previewed) return "Open the preview first";
  return null;
}
