import Link from "next/link";
import { Suspense } from "react";
import { PageSkeleton } from "@/components/page-skeleton";
import { PermissionSwitch } from "@/components/setup/permission-switch";
import { buttonClass } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { pageClass } from "@/components/ui/page";
import { db } from "@/db";
import { loadDemo } from "@/db/demo-mode";
import { getDefaultProfile } from "@/db/profiles";
import { getSetupRecord } from "@/db/setup-answers";
import { PERMISSIONS, permissionState } from "@/domain/permissions";
import { reportKeyring } from "@/lib/report-keyring";
import { verifySession } from "@/lib/session";

const day = (iso: string) => new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "America/New_York" }).format(new Date(iso));

async function Permissions() {
  const { userId } = await verifySession();
  const keyring = reportKeyring();
  const demo = await loadDemo(db, userId);
  const [profile, record] = await Promise.all([getDefaultProfile(db, userId), getSetupRecord(db, userId, keyring)]);
  const common = profile?.commonAnswers ?? null;
  const eeoOn = profile ? profile.eeoDefaults.consentedAt : null;

  return (
    <main className={pageClass}>
      <PageHeader
        title="Permissions"
        subtitle="What ApplyOS may tick or sign for you. Each is separate, off until you turn it on, and can be turned off any time."
        actions={<Link href="/setup" className={buttonClass("ghost")}>Back to questions</Link>}
      />
      {profile ? null : (
        <p className="rounded-lg bg-warn p-4 text-sm text-warn-ink">
          Add your name and email to <Link href="/profile" className="font-medium underline">your profile</Link> first.
        </p>
      )}
      <ul className="max-w-2xl divide-y divide-line rounded-xl border border-line bg-card">
        {PERMISSIONS.map((p) => {
          const state = permissionState(p.key, common, record.grants);
          const name = p.key === "esign" ? (demo.on ? demo.mask(common?.eSignatureName ?? "") : (common?.eSignatureName ?? "")) : undefined;
          return (
            <PermissionSwitch
              key={p.key}
              permission={p}
              on={state.on}
              since={state.since ? day(state.since) : null}
              name={name}
              disabled={demo.on || !profile}
            />
          );
        })}
        <li className="flex flex-col gap-1 p-4 sm:p-5">
          <p className="text-[0.9375rem] font-medium">Voluntary self-identification (EEO)</p>
          <p className="text-[0.8125rem] text-muted">
            {eeoOn ? `On since ${day(eeoOn)}. Your saved answers are filled in.` : "Off. Nothing about you is entered."}
          </p>
          <Link href="/profile?tab=answers" className="tap inline-flex min-h-11 items-center text-sm font-medium text-link">Change it in your profile</Link>
        </li>
      </ul>
      <p className="max-w-2xl text-[0.8125rem] text-muted">
        Always yours, with no switch: background, credit and drug checks, non-compete agreements, marketing, recording or AI
        note-taker consent, and job offers. Whether employers may text you is a question on the previous page.
      </p>
    </main>
  );
}

export default function PermissionsPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Permissions />
    </Suspense>
  );
}
