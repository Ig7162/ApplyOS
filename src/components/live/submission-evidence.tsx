import { cardClass } from "@/components/ui/card";
import { db } from "@/db";
import { listSubmissions } from "@/db/submissions";
import { signStorageKey } from "@/lib/storage";
import { storageSigningSecret } from "@/lib/storage-server";

/** Server component. `userId` must come from verifySession(); the screenshot links expire after 5 minutes. */
export async function SubmissionEvidence({ userId, applicationId }: { userId: string; applicationId: string }) {
  const row = (await listSubmissions(db, userId, [applicationId])).get(applicationId);
  if (!row) return null;
  const shots = [
    { key: row.beforeKey, title: "Before submitting" },
    { key: row.afterKey, title: "After submitting" },
  ].flatMap((s) => (s.key ? [{ title: s.title, url: `/api/files/${signStorageKey(storageSigningSecret(), s.key, 300)}` }] : []));
  return (
    <section aria-labelledby="submission-title" className={`${cardClass} flex flex-col gap-2`}>
      <h2 id="submission-title" className="text-lg font-semibold">
        {!row.submittedAt ? "Submit was pressed, but not confirmed" : row.auto ? "Submitted automatically" : "Submitted"}
      </h2>
      <p className="text-sm text-muted">
        {row.submittedAt ? row.submittedAt.toLocaleString("en-US", { timeZone: "UTC" }) + " UTC" : "Check your email before submitting or retrying."}
        {shots.length === 0 ? " Screenshots are deleted after 90 days." : ""}
      </p>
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
