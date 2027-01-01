import { deleteWorkdayAccountAction } from "@/app/profile/workday-actions";
import { Badge } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { Explain, FeatureCard } from "@/components/ui/feature-card";
import type { WorkdayAccountRow } from "@/db/workday-accounts";
import { WORKDAY_STATUS_LABEL } from "@/domain/workday-account";
import { RevealPassword } from "./reveal-password";
import { WorkdayAliasForm } from "./workday-alias-form";
import { WorkdayAutoForm } from "./workday-auto-form";

export function WorkdayAccounts({ accounts, alias, profileEmail, vaultReady, auto, demo }: {
  accounts: readonly WorkdayAccountRow[];
  alias: string | null;
  profileEmail: string;
  vaultReady: boolean;
  /** "Create accounts without asking". */
  auto: { enabled: boolean; since: Date | null };
  /** Demo mode: emails arrive masked; the alias form and passwords are not shown. */
  demo?: boolean;
}) {
  return (
    <FeatureCard
      collapsible
      level={3}
      title="Job-site accounts"
      status={!vaultReady ? "Not available on this server" : accounts.length === 0 ? "No accounts yet" : `${accounts.length} ${accounts.length === 1 ? "account" : "accounts"}`}
    >
      <p className="text-sm text-muted">
        {auto.enabled ? "ApplyOS makes each Workday account as it is needed and asks before making any other" : "ApplyOS asks before making each account"}, then signs in itself. You verify the email.
      </p>
      <Explain label="Who can see these passwords?">
        <p>You can, with your ApplyOS password. They are saved encrypted, but whoever runs this server could read them. Each one is made up for that site and used nowhere else.</p>
      </Explain>
      {!vaultReady ? (
        <p role="alert" className="text-sm text-danger-ink">
          This server isn&apos;t set up to store account passwords, so no account can be created or used.
        </p>
      ) : null}
      {demo ? (
        <p className="text-sm">Create accounts without asking: {auto.enabled ? "on" : "off"}.</p>
      ) : (
        <WorkdayAutoForm key={String(auto.enabled)} enabled={auto.enabled} since={auto.since?.toISOString().slice(0, 10) ?? null} ready={vaultReady} />
      )}
      {demo ? null : <WorkdayAliasForm alias={alias} profileEmail={profileEmail} />}
      {accounts.length === 0 ? (
        <p className="text-sm text-muted">No accounts yet.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line">
          {accounts.map((a) => (
            <li key={a.id} className="flex flex-col gap-2 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 break-all text-sm font-semibold">{a.company} · {a.tenantHost}</span>
                <Badge variant={a.status === "ACTIVE" ? "active" : "needs-you"}>{WORKDAY_STATUS_LABEL[a.status]}</Badge>
              </div>
              <p className="text-xs text-muted">{a.email} · created {a.createdAt.toISOString().slice(0, 10)}</p>
              {demo ? null : <RevealPassword accountId={a.id} label="Reveal password" firstTime={!a.passwordSeen} />}
              <details className="text-sm">
                <summary className="flex min-h-11 cursor-pointer items-center text-danger-ink">Delete</summary>
                <div className="flex flex-col gap-2">
                  <p className="text-muted">
                    This removes only ApplyOS&apos;s copy, password included. The account itself stays. To remove it, sign
                    in at {a.tenantHost} and look for Account Settings, Delete account. If there is no such option, ask the employer.
                  </p>
                  <form action={deleteWorkdayAccountAction}>
                    <input type="hidden" name="id" value={a.id} />
                    <ConfirmButton message="Delete ApplyOS's copy of this account, password included? This cannot be undone." className={buttonClass("danger")}>Delete ApplyOS&apos;s copy</ConfirmButton>
                  </form>
                </div>
              </details>
            </li>
          ))}
        </ul>
      )}
    </FeatureCard>
  );
}
