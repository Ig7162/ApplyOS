import { db } from "@/db";
import { getLatestTailored, getTailoringState, listAutoTailored } from "@/db/tailored-resumes";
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

const SWAP: Record<string, { text: string; tone: string }> = {
  SWAPPING: { text: "Uploading to the form…", tone: "" },
  SWAPPED: { text: "On the form", tone: "text-green-700" },
  SWAP_WAITING: { text: "The run has not reached the resume field yet. It will attach this version; check it before you submit.", tone: "" },
  SWAP_FAILED: { text: "Couldn't swap — upload it yourself", tone: "text-amber-700 dark:text-amber-400" },
};

/** Server component. `userId` must come from verifySession() in the page that renders it. */
export async function TailoredResumeCard({ userId, applicationId, awaiting = false }: { userId: string; applicationId: string; awaiting?: boolean }) {
  const [row, state] = await Promise.all([getLatestTailored(db, userId, applicationId), getTailoringState(db, userId, applicationId)]);
  const generation = state?.generation ?? null;
  const autoUsed = (await listAutoTailored(db, userId, [applicationId])).get(applicationId);
  const fallback = state?.resumeUsed === "ORIGINAL" && generation?.startsWith("AUTO_") ? generation.slice(5) : null;
  const url = row ? `/api/files/${signStorageKey(storageSigningSecret(), row.fileKey, 300)}` : null;
  return (
    <section aria-labelledby="tailored-title" className="flex flex-col gap-3">
      <h2 id="tailored-title" className="text-lg font-semibold">Tailored resume</h2>
      {row?.status === "APPROVED" && state?.resumeUsed && SWAP[state.resumeUsed] ? (
        // An unanswered request only means "uploading" while the run is still waiting.
        <p role="status" className={`text-sm font-medium ${SWAP[!awaiting && state.resumeUsed === "SWAPPING" ? "SWAP_FAILED" : state.resumeUsed]?.tone}`}>
          {SWAP[!awaiting && state.resumeUsed === "SWAPPING" ? "SWAP_FAILED" : state.resumeUsed]?.text}
        </p>
      ) : null}
      {autoUsed ? (
        <p role="status" className="text-sm font-medium">
          Tailored automatically ·{" "}
          <a className="underline" href={`/api/tailored-resumes/${autoUsed}/preview`} target="_blank" rel="noopener noreferrer">Preview</a>
        </p>
      ) : null}
      {fallback ? <p role="status" className="text-sm font-medium text-amber-700 dark:text-amber-400">Used your normal resume: {fallback}</p> : null}
      {state?.resumeUsed === "ORIGINAL" && awaiting ? (
        <p role="status" className="text-sm font-medium text-amber-700 dark:text-amber-400">
          This run uploaded your original resume. Approve a tailored version to put it on this application instead.
        </p>
      ) : state?.resumeUsed === "ORIGINAL" ? (
        <p role="status" className="text-sm font-medium text-amber-700 dark:text-amber-400">
          The last run uploaded your original resume: no tailored version was approved when it reached the form. To swap it,
          approve, download the PDF and attach it on the form yourself.
        </p>
      ) : state?.resumeUsed === "TAILORED" && !autoUsed ? (
        <p role="status" className="text-sm text-green-700">The last run uploaded the approved tailored resume.</p>
      ) : null}
      {generation === "QUEUED" ? <p className="text-sm">Writing a draft. Reload in a minute.</p> : null}
      {generation && generation !== "QUEUED" && !generation.startsWith("AUTO_") ? (
        <p role="alert" className="text-sm text-red-600">{FAILURES[generation] ?? "Tailoring failed. Try again later."}</p>
      ) : null}
      {row && url ? (
        <>
          <p className="text-sm">
            {row.autoApproved && row.status === "APPROVED" ? "Approved automatically, not reviewed by you" : STATUS[row.status]} · <a className="underline" href={url}>Download PDF</a>
          </p>
          <p className="text-xs text-zinc-500">Built only from your profile data: anything that is only in your uploaded file is not in it.</p>
          <PdfPreview key={row.id} rowId={row.id} version={row.updatedAt.getTime()}>
            <TailoredReview key={`${row.id}-${row.updatedAt.getTime()}`} applicationId={applicationId} rowId={row.id} status={row.status} content={row.content} lint={row.lint} awaiting={awaiting} />
          </PdfPreview>
        </>
      ) : null}
      <TailorButton applicationId={applicationId} again={row !== null} pending={generation === "QUEUED"} />
    </section>
  );
}
