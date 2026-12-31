import { cardClass } from "@/components/ui/card";
import { db } from "@/db";
import { listSubmissions } from "@/db/submissions";
import { listPresses } from "@/db/submit-presses";
import { pressLine } from "@/domain/submit-press";
import { signStorageKey } from "@/lib/storage";
import { storageSigningSecret } from "@/lib/storage-server";

/**
 * Server component. `userId` must come from verifySession(); the screenshot links expire after 5 minutes.
 * `submitted`: the application went out, so an application ApplyOS never pressed Submit on was sent in the live view.
 */
export async function SubmissionEvidence({ userId, applicationId, submitted }: { userId: string; applicationId: string; submitted: boolean }) {
  const row = (await listSubmissions(db, userId, [applicationId])).get(applicationId);
  if (!row && !submitted) return null;
  const presses = await listPresses(db, userId, applicationId);
  const shots = [
    { key: row?.beforeKey, title: "Before submitting" },
    { key: row?.afterKey, title: "After submitting" },
  ].flatMap((s) => (s.key ? [{ title: s.title, url: `/api/files/${signStorageKey(storageSigningSecret(), s.key, 300)}` }] : []));
  return (
    <section aria-labelledby="submission-title" className={`${cardClass} flex flex-col gap-2`}>
      <h2 id="submission-title" className="text-lg font-semibold">
        {!row ? "Submitted in the live view" : !row.submittedAt ? "Submit was pressed, but not confirmed" : row.auto ? "Submitted automatically" : "Submitted"}
      </h2>
      <p className="text-sm text-muted">
        {!row
          ? "ApplyOS didn't press Submit on this one. The site showed its confirmation page while the run was waiting."
          : row.submittedAt
            ? row.submittedAt.toLocaleString("en-US", { timeZone: "UTC" }) + " UTC"
            : "Check your email before submitting or retrying."}
        {row && shots.length === 0 ? " Screenshots are deleted after 90 days." : ""}
      </p>
      {row?.auto ? null : (
        <div className="flex flex-col gap-1 text-sm">
          <h3 className="font-medium">Which device</h3>
          {presses.length > 0 ? (
            <ul className="flex flex-col gap-1 text-muted">
              {presses.map((p, i) => <li key={i} className="break-words">{pressLine(p)}</li>)}
            </ul>
          ) : (
            <p className="text-muted">None on record.</p>
          )}
        </div>
      )}
      {shots.map((s) => (
        <details key={s.title}>
          <summary className="flex min-h-11 cursor-pointer items-center text-sm underline">{s.title}</summary>
          {/* eslint-disable-next-line @next/next/no-img-element -- a private, signed, short-lived URL */}
          <img src={s.url} alt={`Screenshot: ${s.title.toLowerCase()}`} className="mt-2 w-full border border-line" />
        </details>
      ))}
    </section>
  );
}
