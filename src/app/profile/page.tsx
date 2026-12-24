import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { RunCapForm } from "@/components/jobs/run-cap-form";
import { PageSkeleton } from "@/components/page-skeleton";
import { AutoSubmitForm } from "@/components/profile/auto-submit-form";
import { FirstHourForm } from "@/components/profile/first-hour-form";
import { profileCompleteness, type Completeness } from "@/components/profile/completeness";
import { LearnedAnswers } from "@/components/profile/learned-answers";
import { OvernightForm } from "@/components/profile/overnight-form";
import { ParkAfterForm } from "@/components/profile/park-after-form";
import { PhoneApp } from "@/components/profile/phone-app";
import { PortfolioSection } from "@/components/profile/portfolio-section";
import { ProfileForm } from "@/components/profile/profile-form";
import { PROFILE_TABS } from "@/components/profile/profile-tabs";
import { ResumeUpload } from "@/components/profile/resume-upload";
import { WorkdayAccounts } from "@/components/workday/workday-accounts";
import { getWorkdayAliasEmail, listWorkdayAccounts } from "@/db/workday-accounts";
import { usableVaultKeyring } from "@/lib/workday-crypto";
import { ProfileTailoring, ProjectList } from "@/components/resume/profile-tailoring";
import { cardClass } from "@/components/ui/card";
import { FeatureCard } from "@/components/ui/feature-card";
import { PageHeader } from "@/components/ui/page-header";
import { ProgressBar } from "@/components/ui/progress-bar";
import { Tabs, TabButton, TabSection } from "@/components/ui/tabs";
import { db } from "@/db";
import { EeoKeyMissingError } from "@/db/eeo-storage";
import { countHeld, getLastSummary, getOvernightSettings } from "@/db/overnight";
import { getFreeSlotAfterMinutes } from "@/db/free-slot";
import { getParkAfterMinutes } from "@/db/prepared";
import { getDefaultProfile, type EditableProfile } from "@/db/profiles";
import { demoSource, getDemoSettings, loadDemo } from "@/db/demo-mode";
import { getProfileFacts, isTailorAutoUse, isTailoringEnabled } from "@/db/tailored-resumes";
import { PrivacySection } from "@/components/demo/privacy-section";
import { AppearanceSection } from "@/components/theme/appearance-section";
import { DemoNote } from "@/components/demo/demo-note";
import { ResumePreview } from "@/components/resume/resume-preview";
import { getFirstHourSettings } from "@/db/first-hour";
import { getPushEnabled } from "@/db/push-subscriptions";
import { getDailyRunCap, getRunsUsedToday } from "@/db/run-quota";
import { getAutoSubmitSettings } from "@/db/submissions";
import { NEVER_AUTO_SUBMITTED } from "@/domain/auto-submit-gate";
import { loadPushEnv } from "@/lib/push-env";
import { verifySession } from "@/lib/session";
import { signStorageKey } from "@/lib/storage";
import { storageSigningSecret } from "@/lib/storage-server";

const main = "mx-auto flex w-full max-w-[74rem] flex-1 flex-col gap-6 p-4 sm:p-8 lg:px-10";
const panel = "flex flex-col gap-6 pt-6";

function CompletenessMeter({ percent, missing }: Completeness) {
  return (
    <div className={`${cardClass} !rounded-xl !px-3.5 !py-2.5`}>
      <div className="flex items-center gap-2.5 text-sm">
        <span className="text-muted">Profile complete</span>
        <ProgressBar label="Profile complete" value={percent} className="w-28" />
        <span className="font-semibold">{percent}%</span>
      </div>
      {missing.length > 0 ? <p className="mt-1 max-w-xs text-xs text-muted">Still empty: {missing.join(", ")}</p> : null}
    </div>
  );
}

function SettingsGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-3">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-muted">{title}</h2>
      {children}
    </section>
  );
}

async function ProfileContent() {
  const session = await verifySession();
  let profile: EditableProfile | null;
  try {
    profile = await getDefaultProfile(db, session.userId);
  } catch (err) {
    if (!(err instanceof EeoKeyMissingError)) throw err;
    return (
      <main className={main}>
        <PageHeader title="Profile" />
        <p role="alert" className="text-sm text-danger-ink">
          Your saved EEO answers are encrypted, but EEO_ENCRYPTION_KEY is missing on the server, so the profile can&apos;t be opened.
          Put the key back in .env and restart the app. Without the original key those answers cannot be recovered.
        </p>
      </main>
    );
  }
  const now = new Date();
  const autoSubmit = await getAutoSubmitSettings(db, session.userId);
  const parkAfter = await getParkAfterMinutes(db, session.userId);
  const freeSlotAfter = (await getFreeSlotAfterMinutes(db, session.userId)) ?? 0;
  const pushEnabled = await getPushEnabled(db, session.userId);
  const runCap = await getDailyRunCap(db, session.userId);
  const runsUsed = await getRunsUsedToday(db, session.userId, now);
  const overnight = await getOvernightSettings(db, session.userId);
  const firstHour = await getFirstHourSettings(db, session.userId);
  const workdayAccounts = await listWorkdayAccounts(db, session.userId);
  const workdayAlias = await getWorkdayAliasEmail(db, session.userId);
  const held = await countHeld(db, session.userId);
  const lastNight = await getLastSummary(db, session.userId);
  const demoSettings = await getDemoSettings(db, session.userId);
  const demo = await loadDemo(db, session.userId);
  const [tailoring, tailorAuto] = await Promise.all([isTailoringEnabled(db, session.userId), isTailorAutoUse(db, session.userId)]);
  // In demo mode no editor is rendered at all: a stand-in value must never be one click from being saved.
  const source = demo.masker ? (await getProfileFacts(db, session.userId))?.source : undefined;
  const preview = demo.masker && source ? <div className={cardClass}><ResumePreview source={demoSource(source, demo.masker)} /></div> : null;
  // No link to the real file in demo mode.
  const resumeUrl = profile?.baseResumeKey && !demo.on
    ? `/api/files/${signStorageKey(storageSigningSecret(), profile.baseResumeKey, 300)}`
    : null;

  return (
    <main className={main}>
      <PageHeader
        title="Profile"
        subtitle="Everything ApplyOS uses to fill applications for you."
        actions={<CompletenessMeter {...profileCompleteness(profile)} />}
      />
      <Tabs label="Profile sections" tabs={PROFILE_TABS}>
        <div className={panel}>
          {demo.on ? (
            <>
              <TabSection tab={["basics", "experience", "answers"]} className="flex max-w-3xl flex-col gap-6">
                <DemoNote>your profile is read only here. Turn demo mode off under Automation to edit it.</DemoNote>
                {preview}
              </TabSection>
              <TabSection tab="projects" className="flex max-w-3xl flex-col gap-6">
                <DemoNote>projects and portfolio tools are read only here. <Link href="/portfolio" className="underline">Open the portfolio preview</Link>.</DemoNote>
                {preview}
              </TabSection>
              <TabSection tab="resume" className="flex max-w-3xl flex-col gap-6">
                <DemoNote>your uploaded file, facts and tailoring settings are hidden.</DemoNote>
                {preview}
              </TabSection>
            </>
          ) : (
            <>
              <TabSection tab={["basics", "experience", "answers"]} className="flex max-w-3xl flex-col gap-6">
                <ProfileForm
                  defaults={{
                    fullName: profile?.resumeData.basics.fullName ?? session.name,
                    email: profile?.resumeData.basics.email ?? session.email,
                    profile,
                  }}
                />
              </TabSection>
              <TabSection tab="answers" className="max-w-3xl">
                <LearnedAnswers userId={session.userId} />
              </TabSection>
              <TabSection tab="projects" className="flex max-w-3xl flex-col gap-6">
                <ProjectList userId={session.userId} />
                <PortfolioSection />
              </TabSection>
              <TabSection tab="resume">
                <ProfileTailoring userId={session.userId} upload={<ResumeUpload hasProfile={Boolean(profile)} resumeUrl={resumeUrl} />} />
              </TabSection>
            </>
          )}
          <TabSection tab="automation" className="flex max-w-3xl flex-col gap-8">
            <SettingsGroup title="Applying for you">
              <AutoSubmitForm {...autoSubmit} neverSubmitted={NEVER_AUTO_SUBMITTED} />
              <FirstHourForm settings={firstHour} />
              <FeatureCard collapsible level={3} title="Daily run limit" status={`${runsUsed} of ${runCap} used today`}>
                <RunCapForm cap={runCap} used={runsUsed} />
              </FeatureCard>
            </SettingsGroup>
            <SettingsGroup title="Timing">
              <ParkAfterForm minutes={parkAfter} freeSlotMinutes={freeSlotAfter} />
              <OvernightForm settings={overnight} held={held} lastNight={lastNight} timeZones={Intl.supportedValuesOf("timeZone")} />
            </SettingsGroup>
            <SettingsGroup title="Resume">
              <FeatureCard
                level={3}
                title="Tailored resumes"
                status={!tailoring ? "Off" : tailorAuto ? "On · used automatically, without you reading them" : "On · you approve each one"}
                action={<TabButton tab="resume" className="inline-flex min-h-11 items-center text-sm font-medium text-link underline">Change under Resume</TabButton>}
              />
            </SettingsGroup>
            <SettingsGroup title="Notifications">
              <PhoneApp vapidPublicKey={loadPushEnv().vapid?.publicKey ?? null} enabled={pushEnabled} />
            </SettingsGroup>
            <SettingsGroup title="Privacy">
              <PrivacySection settings={demoSettings} />
              <AppearanceSection />
            </SettingsGroup>
            <SettingsGroup title="Accounts">
              <WorkdayAccounts
                accounts={demo.mask(workdayAccounts)}
                alias={demo.on ? null : workdayAlias}
                profileEmail={demo.mask(profile?.resumeData.basics.email ?? session.email)}
                demo={demo.on}
                vaultReady={usableVaultKeyring() !== null}
              />
            </SettingsGroup>
          </TabSection>
        </div>
      </Tabs>
    </main>
  );
}

export default function ProfilePage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <ProfileContent />
    </Suspense>
  );
}
