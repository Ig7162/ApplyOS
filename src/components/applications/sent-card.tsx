import { deleteSentRecordAction } from "@/app/applications/sent-actions";
import { buttonClass } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { FeatureCard } from "@/components/ui/feature-card";
import { db } from "@/db";
import { loadDemo } from "@/db/demo-mode";
import { getSentRecord } from "@/db/sent-records";
import { reportKeyring } from "@/lib/report-keyring";
import { signStorageKey } from "@/lib/storage";
import { storageSigningSecret } from "@/lib/storage-server";

/** The lasting record of what the company received. The caller shows it only for a submitted application. */
export async function SentCard({ userId, applicationId }: { userId: string; applicationId: string }) {
  const view = await getSentRecord(db, userId, applicationId, reportKeyring());
  if (view.state !== "kept") {
    return (
      <p className="mt-4 text-sm text-muted">
        {view.state === "deleted"
          ? "You deleted the record of what was sent."
          : "No saved copy of what was sent. For older applications, the details were deleted after 30 days."}
      </p>
    );
  }
  const demo = await loadDemo(db, userId);
  const answers = demo.mask(view.answers);
  const posting = demo.mask(view.posting);
  return (
    <div className="mt-4">
      <FeatureCard collapsible id="sent" title="What was sent" status="Your answers, resume and the job post, as they were">
        {answers ? (
          <>
            <dl className="flex flex-col divide-y divide-line text-sm">
              {answers.answers.map((a, i) => (
                <div key={i} className="py-2">
                  <dt className="text-muted">{a.label}</dt>
                  <dd className="whitespace-pre-wrap break-words">{a.value ?? "Answered (not kept)"}</dd>
                </div>
              ))}
            </dl>
            {answers.byHand.length > 0 ? <p className="text-sm text-muted">Left for you to answer, so not recorded: {answers.byHand.join(", ")}.</p> : null}
            <p className="text-sm text-muted">Email and phone are shortened. Changes you typed on the page may not show.</p>
          </>
        ) : (
          <p className="text-sm text-muted">{view.locked ? "The saved answers can't be read on this server." : "The answers weren't kept."}</p>
        )}
        {view.resume && !demo.on ? (
          <a className="tap text-sm text-link underline" href={`/api/files/${signStorageKey(storageSigningSecret(), view.resume.key, 300)}`}>
            Download the {view.resume.tailored ? "tailored resume" : "resume"} you sent
          </a>
        ) : null}
        {posting ? (
          <details className="text-sm">
            <summary className="flex min-h-11 cursor-pointer items-center text-link underline">The job post</summary>
            <p className="whitespace-pre-wrap break-words pt-2">{posting}</p>
          </details>
        ) : (
          <p className="text-sm text-muted">The job post wasn&apos;t captured.</p>
        )}
        {demo.on ? null : (
          <form action={deleteSentRecordAction}>
            <input type="hidden" name="applicationId" value={applicationId} />
            <ConfirmButton message="Delete this record? It can't be brought back." className={buttonClass("secondary", "text-danger-ink")}>Delete this record</ConfirmButton>
          </form>
        )}
      </FeatureCard>
    </div>
  );
}
