/** A queued job held because its site rarely gets finished (domain/site-readiness.ts): why, and the two ways on. */
import { runAnywayAction } from "@/app/review/xray/actions";
import { buttonClass } from "@/components/ui/button";
import { cardClass } from "@/components/ui/card";

export const NOT_READY = "Not ready yet";

export function ApplyYourself({ href, variant = "secondary", context }: { href: string; variant?: "primary" | "secondary"; context?: string }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={buttonClass(variant)}>
      Apply yourself{context ? <span className="sr-only">: {context}</span> : null}
    </a>
  );
}

export function RunAnyway({ id, className }: { id: string; className: string }) {
  return (
    <form action={runAnywayAction}>
      <input type="hidden" name="id" value={id} />
      <button type="submit" className={className}>Run anyway</button>
    </form>
  );
}

export function NotReadyCard({ id, reason, jobUrl, demo }: { id: string; reason: string; jobUrl?: string | undefined; demo: boolean }) {
  return (
    <section aria-labelledby="not-ready-title" className={`${cardClass} flex flex-col gap-3`}>
      <h2 id="not-ready-title" className="text-base font-semibold">{NOT_READY}</h2>
      <p className="text-sm">{reason}</p>
      <p className="text-sm text-muted">ApplyOS hasn&apos;t started it. It stays in your queue and is tried again if that changes.</p>
      <div className="flex flex-wrap gap-2">
        {jobUrl ? <ApplyYourself href={jobUrl} variant="primary" /> : null}
        {demo ? null : <RunAnyway id={id} className={buttonClass("secondary")} />}
      </div>
    </section>
  );
}
