"use client";

import { SOURCE_LABELS, verificationLabel, type BulletCheck, type BulletStatus, type Claim, type Verification } from "@/domain/claim-verification";

const pill = "inline-flex items-center rounded-full px-3 py-1 text-xs font-medium";
const summary = "flex min-h-11 cursor-pointer list-none flex-wrap items-center gap-2";

const STATUS: Record<BulletStatus, { label: string; tone: string }> = {
  verified: { label: "✓ Numbers and tools match", tone: "bg-info text-info-ink" },
  yours: { label: "Your wording", tone: "bg-warn text-warn-ink" },
  claimed: { label: "Your claim", tone: "bg-warn text-warn-ink" },
  fix: { label: "Needs a fix", tone: "bg-danger text-danger-ink" },
  check: { label: "Needs a look", tone: "bg-warn text-warn-ink" },
};

function where(claim: Claim, status: BulletStatus): string {
  if (claim.sources.length === 0) return status === "claimed" ? "nothing in your data shows it (your claim)" : "nothing for this bullet shows it";
  return claim.sources.map((s) => (s.via ? `${SOURCE_LABELS[s.from]} (${s.via})` : SOURCE_LABELS[s.from])).join(", ");
}

/** One bullet's status, opening to the list of what backs each number and technology. */
export function VerifiedChip({ check, saving }: { check: BulletCheck | undefined; saving: boolean }) {
  if (saving || !check) return <p className="text-xs text-muted">Checking after your edit…</p>;
  const { label, tone } = check.status === "verified" && check.says.length > 0 ? { label: "Says more than yours", tone: STATUS.check.tone } : STATUS[check.status];
  return (
    <details className="text-xs">
      <summary className={summary}>
        <span className={`${pill} ${tone}`}>{label}</span>
        <span className="text-link underline">Backed by</span>
      </summary>
      {check.sourceChanged ? <p className="text-warn-ink">Your profile bullet changed since this draft was written. Write a new draft to check it again.</p> : null}
      {check.says.length > 0 ? <p className="text-warn-ink">Your own line doesn&apos;t say this, so check that it&apos;s true: {check.says.map((s) => `“${s}”`).join(", ")}</p> : null}
      {check.claims.length === 0 ? (
        <p className="text-muted">No numbers or technologies to check.</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {check.claims.map((c) => (
            <li key={`${c.kind}:${c.value}`}>
              <span className="font-semibold">{c.value}</span>: <span className={c.sources.length === 0 ? "text-warn-ink" : "text-muted"}>{where(c, check.status)}</span>
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}

/** The whole draft's status, with a link to the first claim that needs a look. */
export function ClaimSummary({ verification, rowId, saving }: { verification: Verification; rowId: string; saving: boolean }) {
  const { allVerified, needsLook, first } = verification;
  const label = verificationLabel(verification);
  return (
    <div className="flex flex-col">
      <div className="flex min-h-11 items-center">
        {saving ? (
          <span className={`${pill} bg-neutral-badge text-neutral-badge-ink`}>Checking claims…</span>
        ) : allVerified ? (
          <span className={`${pill} bg-info text-info-ink`}>{label}</span>
        ) : needsLook === 0 ? (
          <span className={`${pill} bg-warn text-warn-ink`}>{label}</span>
        ) : (
          <a className="inline-flex min-h-11 items-center" href={first === "general" ? `#general-${rowId}` : `#bullet-${first}`}>
            <span className={`${pill} bg-warn text-warn-ink underline`}>
              {label}
            </span>
          </a>
        )}
      </div>
      <details className="text-xs">
        <summary className={`${summary} text-link underline`}>What is checked?</summary>
        <div className="flex flex-col gap-1 text-muted">
          <p>Every number has to be in that bullet or its impact fact. Technologies ApplyOS recognises, or you list on your profile, have to be in that bullet, its impact fact or the project&apos;s technology list.</p>
          <p>A line that says someone did something your own bullet doesn&apos;t mention is pointed out, but not every change of meaning can be spotted.</p>
          <p>Not checked: other names, or whether your profile itself is right. Read it before you approve.</p>
        </div>
      </details>
    </div>
  );
}
