import { db } from "@/db";
import { getLatestTailored, getTailoringState } from "@/db/tailored-resumes";
import { signStorageKey } from "@/lib/storage";
import { storageSigningSecret } from "@/lib/storage-server";
import { PdfPreview } from "./pdf-preview";
import { TailorButton, TailoredReview } from "./tailored-card";

const FAILURES: Record<string, string> = {
  NO_PROFILE: "Your profile could not be read.",
  NO_EXPERIENCE: "Add bullets to your work experience or projects on the profile page first.",
  NOT_CONFIGURED: "No AI provider is configured.",
  NO_POSTING: "The job description could not be read. Paste it below.",
  INVALID_OUTPUT: "The model's answer was not usable. Try again.",
};
const STATUS = { DRAFT: "Draft: not used until you approve it (an earlier approved version stays in use)", APPROVED: "Approved: runs upload this version", REJECTED: "Not used: your original resume is uploaded" };

/** Server component. `userId` must come from verifySession() in the page that renders it. */
export async function TailoredResumeCard({ userId, applicationId }: { userId: string; applicationId: string }) {
  const [row, state] = await Promise.all([getLatestTailored(db, userId, applicationId), getTailoringState(db, userId, applicationId)]);
  const generation = state?.generation ?? null;
  const url = row ? `/api/files/${signStorageKey(storageSigningSecret(), row.fileKey, 300)}` : null;
  return (
    <section aria-labelledby="tailored-title" className="flex flex-col gap-3">
      <h2 id="tailored-title" className="text-lg font-semibold">Tailored resume</h2>
      {state?.resumeUsed === "ORIGINAL" ? (
        <p role="status" className="text-sm font-medium text-amber-700 dark:text-amber-400">
          The last run uploaded your original resume: no tailored version was approved when it reached the form. To swap it,
          approve, download the PDF and attach it on the form yourself.
        </p>
      ) : state?.resumeUsed === "TAILORED" ? (
        <p role="status" className="text-sm text-green-700">The last run uploaded the approved tailored resume.</p>
      ) : null}
      {generation === "QUEUED" ? <p className="text-sm">Writing a draft. Reload in a minute.</p> : null}
      {generation && generation !== "QUEUED" ? (
        <p role="alert" className="text-sm text-red-600">{FAILURES[generation] ?? "Tailoring failed. Try again later."}</p>
      ) : null}
      {row && url ? (
        <>
          <p className="text-sm">
            {STATUS[row.status]} · <a className="underline" href={url}>Download PDF</a>
          </p>
          <p className="text-xs text-zinc-500">Built only from your profile data: anything that is only in your uploaded file is not in it.</p>
          <PdfPreview key={row.id} rowId={row.id} version={row.updatedAt.getTime()}>
            <TailoredReview key={`${row.id}-${row.updatedAt.getTime()}`} applicationId={applicationId} rowId={row.id} status={row.status} content={row.content} lint={row.lint} />
          </PdfPreview>
        </>
      ) : null}
      <TailorButton applicationId={applicationId} again={row !== null} pending={generation === "QUEUED"} />
    </section>
  );
}
