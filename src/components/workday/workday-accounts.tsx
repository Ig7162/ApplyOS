import { deleteWorkdayAccountAction } from "@/app/profile/workday-actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cardClass } from "@/components/ui/card";
import type { WorkdayAccountRow } from "@/db/workday-accounts";
import { WORKDAY_STATUS_LABEL } from "@/domain/workday-account";
import { RevealPassword } from "./reveal-password";
import { WorkdayAliasForm } from "./workday-alias-form";

export function WorkdayAccounts({ accounts, alias, profileEmail, vaultReady, demo }: {
  accounts: readonly WorkdayAccountRow[];
  alias: string | null;
  profileEmail: string;
  vaultReady: boolean;
  /** Demo mode: emails arrive masked; the alias form and passwords are not shown. */
  demo?: boolean;
}) {
  return (
    <section aria-labelledby="workday-title" className={`${cardClass} flex flex-col gap-4`}>
      <h2 id="workday-title" className="text-lg font-semibold">Workday accounts</h2>
      <p className="text-sm text-muted">
        Many employers need their own Workday account. ApplyOS asks before making each one, then signs in by itself. You verify
        the email yourself.
      </p>
      {!vaultReady ? (
        <p role="alert" className="text-sm text-danger-ink">
          VAULT_ENCRYPTION_KEY is not set on the server (or is malformed), so no account can be created or used.
        </p>
      ) : null}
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
                    This removes only ApplyOS&apos;s copy, password included. The Workday account itself stays. To remove it, sign
                    in at {a.tenantHost} and look for Account Settings, Delete account. If there is no such option, ask the employer.
                  </p>
                  <form action={deleteWorkdayAccountAction}>
                    <input type="hidden" name="id" value={a.id} />
                    <Button type="submit" variant="danger">Delete ApplyOS&apos;s copy</Button>
                  </form>
                </div>
              </details>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
