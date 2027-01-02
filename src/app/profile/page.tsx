import Link from "next/link";
import { CompanyCapForm } from "@/components/profile/company-cap-form";
import { getCompanyCap } from "@/db/company-cap";
import { Suspense, type ReactNode } from "react";
import { RunCapForm } from "@/components/jobs/run-cap-form";
import { PageSkeleton } from "@/components/page-skeleton";
import { AutoSubmitForm } from "@/components/profile/auto-submit-form";
import { FirstHourForm } from "@/components/profile/first-hour-form";
import { profileCompleteness, type Completeness } from "@/components/profile/completeness";
import { LearnedAnswers } from "@/components/profile/learned-answers";
import { ANSWER_GROUPS, stoppedByField, unsetAnswers, unsetByGroup, unsetOnTabs, type AnswerGroupId } from "@/components/profile/answer-fields";
import { AnswerGroup, AnswerLayout, type GroupSummary } from "@/components/profile/answer-groups";
import { OvernightForm } from "@/components/profile/overnight-form";
import { KeepOpenForm } from "@/components/profile/keep-open-form";
import { XrayForm } from "@/components/profile/xray-form";
import { getXraySettings } from "@/db/xray";
import { PhoneApp } from "@/components/profile/phone-app";
import { VerificationInbox } from "@/components/profile/verification-inbox";
import { getMailConnection } from "@/db/mail-connections";
import { ProfileForm } from "@/components/profile/profile-form";
import { PROFILE_TABS } from "@/components/profile/profile-tabs";
import { VacationForm } from "@/components/profile/vacation-form";
import { getVacation } from "@/db/vacation";
import { ResumeUpload } from "@/components/profile/resume-upload";
import { OtherResumes } from "@/components/profile/other-resumes";
import { listBaseResumes } from "@/db/base-resumes";
import { WorkdayAccounts } from "@/components/workday/workday-accounts";
import { getWorkdayAliasEmail, getWorkdayAutoCreate, listWorkdayAccounts } from "@/db/workday-accounts";
import { usableVaultKeyring } from "@/lib/workday-crypto";
import { ResumeDetails } from "@/components/resume/profile-tailoring";
import { TailorSettings } from "@/components/resume/tailor-settings";
import { CoverLetterSettings } from "@/components/cover-letter/cover-letter-settings";
import { getCoverSettings } from "@/db/cover-letters";
import { listLearnedAnswers } from "@/db/learned-answers";
import { Corrections } from "@/components/profile/corrections";
import { loadTopQuestions } from "@/db/handoff-killer";
import { reportKeyring } from "@/lib/report-keyring";
import { cardClass } from "@/components/ui/card";
import { buttonClass } from "@/components/ui/button";
import { FeatureCard } from "@/components/ui/feature-card";
import { PageHeader } from "@/components/ui/page-header";
import { pageClass } from "@/components/ui/page";
import { ProgressBar } from "@/components/ui/progress-bar";
import { Tabs, TabSection } from "@/components/ui/tabs";
import { db } from "@/db";
import { EeoKeyMissingError } from "@/db/eeo-storage";
import { countHeld, getLastSummary, getOvernightSettings } from "@/db/overnight";
import { getHoldSettings } from "@/db/prepared";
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
import { isSubmitLocked } from "@/db/submit-lock";
import { SubmitLockForm } from "@/components/profile/submit-lock-form";
import { NEVER_AUTO_SUBMITTED } from "@/domain/auto-submit-gate";
import { loadPushEnv } from "@/lib/push-env";
import { verifySession } from "@/lib/session";
import { signStorageKey } from "@/lib/storage";
import { storageSigningSecret } from "@/lib/storage-server";

const panel = "flex flex-col gap-6 pt-5";

/** Where each item of the completeness checklist is filled in. */
const MISSING_HREF: Readonly<Record<string, string>> = {
  "Work experience": "/profile?tab=experience",
  Education: "/profile?tab=experience#profile-education",
  Skills: "/profile?tab=experience",
  "Resume file": "/profile?tab=experience#resume-file",
  "Work authorization answer": "/profile?tab=answers#common-answers",
  "Sponsorship answers": "/profile?tab=answers#common-answers",
};

function CompletenessMeter({ percent, missing }: Completeness) {
  return (
    <div className="flex max-w-md flex-col gap-1">
      <div className="flex items-center gap-2.5 text-sm">
        <span className="text-muted">Profile complete</span>
        <ProgressBar label="Profile complete" value={percent} className="w-28" />
        <span className="font-mono font-medium">{percent}%</span>
      </div>
      {missing.length > 0 ? (
        <p className="flex flex-wrap gap-x-3 text-xs text-muted">
          Still empty:
          {missing.map((item) => (
            // A plain link: the tab is read from the URL.
            <a key={item} href={MISSING_HREF[item] ?? "/profile?tab=basics"} className="tap text-link underline">{item}</a>
          ))}
        </p>
      ) : null}
    </div>
  );
}

/** A set of settings as one card, its rows separated by hairlines. */
function SettingsGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-2">
      <h2 className="text-sm font-semibold text-muted">{title}</h2>
      <div className="flex flex-col rounded-xl border border-line bg-card [&>section]:rounded-none [&>section]:border-0 [&>section]:bg-transparent [&>section+section]:border-t [&>section+section]:border-line">
        {children}
      </div>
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
      <main className={pageClass}>
        <PageHeader title="Profile" />
        <p role="alert" className="text-sm text-danger-ink">
          Your saved self-identification answers are encrypted and the server has lost the key that opens them, so the profile
          can&apos;t be shown. Ask the person who runs this server to restore it. Without the original key those answers cannot be recovered.
        </p>
      </main>
    );
  }
  const now = new Date();
  const autoSubmit = await getAutoSubmitSettings(db, session.userId);
  const submitLock = await isSubmitLocked(db, session.userId);
  const hold = await getHoldSettings(db, session.userId);
  const xray = await getXraySettings(db, session.userId);
  const pushEnabled = await getPushEnabled(db, session.userId);
  const runCap = await getDailyRunCap(db, session.userId);
  const runsUsed = await getRunsUsedToday(db, session.userId, now);
  const companyCap = await getCompanyCap(db, session.userId);
  const overnight = await getOvernightSettings(db, session.userId);
  const firstHour = await getFirstHourSettings(db, session.userId);
  const workdayAccounts = await listWorkdayAccounts(db, session.userId);
  const workdayAlias = await getWorkdayAliasEmail(db, session.userId);
  const workdayAuto = await getWorkdayAutoCreate(db, session.userId);
  const mail = await getMailConnection(db, session.userId);
  const held = await countHeld(db, session.userId);
  const lastNight = await getLastSummary(db, session.userId);
  const demoSettings = await getDemoSettings(db, session.userId);
  const demo = await loadDemo(db, session.userId);
  const [tailoring, tailorAuto] = await Promise.all([isTailoringEnabled(db, session.userId), isTailorAutoUse(db, session.userId)]);
  const coverSettings = await getCoverSettings(db, session.userId);
  const learned = demo.on ? [] : await listLearnedAnswers(db, session.userId);
  const unset = unsetAnswers(profile);
  const byGroup = unsetByGroup(unset);
  const tabCounts = unsetOnTabs(profile);
  // Only questions the profile could answer, and only from the applications' own reports.
  const stoppedIds = demo.on ? {} : stoppedByField(await loadTopQuestions(db, session.userId, reportKeyring()));
  const stopped = Object.fromEntries(Object.entries(stoppedIds).map(([name, ids]) => [name, ids.length]));
  const counted: readonly AnswerGroupId[] = ["eligibility", "screening", "location", "preferences"];
  const summaries = Object.fromEntries(
    ANSWER_GROUPS.map((g): [AnswerGroupId, GroupSummary] => [g.id, { unset: byGroup[g.id] ?? 0, counted: counted.includes(g.id), ...(g.id === "runs" ? { total: learned.length } : {}) }]),
  ) as Record<AnswerGroupId, GroupSummary>;
  const firstOpen = counted.find((id) => summaries[id].unset > 0) ?? "eligibility";
  const tabs = PROFILE_TABS.map((t) => ({
    ...t,
    count: t.id === "basics" ? tabCounts.basics : t.id === "experience" ? tabCounts.experience : t.id === "answers" ? unset.size : 0,
  }));
  // In demo mode no editor is rendered at all: a stand-in value must never be one click from being saved.
  const source = demo.masker ? (await getProfileFacts(db, session.userId))?.source : undefined;
  const preview = demo.masker && source ? <div className={cardClass}><ResumePreview source={demoSource(source, demo.masker)} /></div> : null;
  // No link to the real file in demo mode.
  const resumeUrl = profile?.baseResumeKey && !demo.on
    ? `/api/files/${signStorageKey(storageSigningSecret(), profile.baseResumeKey, 300)}`
    : null;

  const vacation = await getVacation(db, session.userId);
  // Only once there is a main resume to stand beside.
  const otherResumes = profile?.baseResumeKey && !demo.on ? (await listBaseResumes(db, session.userId)).map((r) => ({ id: r.id, label: r.label })) : null;

  return (
    <main className={pageClass}>
      <PageHeader title="Profile" subtitle="What ApplyOS uses to fill applications for you." />
      {(() => {
        const completeness = profileCompleteness(profile);
        return completeness.percent < 100 ? <CompletenessMeter {...completeness} /> : null;
      })()}
      <Tabs label="Profile sections" tabs={tabs}>
        <div className={panel}>
          {demo.on ? (
            <TabSection tab={["basics", "experience", "answers"]} className="flex max-w-3xl flex-col gap-6">
              <DemoNote>
                your profile, resume file and projects are read only here. Turn demo mode off under Automation to edit them.{" "}
                <Link href="/portfolio" className="underline">Open the portfolio preview</Link>.
              </DemoNote>
              {preview}
            </TabSection>
          ) : (
            <div className="flex flex-col gap-6 empty:hidden">
              <TabSection tab="experience" className="max-w-3xl">
                <ResumeUpload hasProfile={Boolean(profile)} resumeUrl={resumeUrl} />
                {otherResumes ? <div className="mt-3"><OtherResumes resumes={otherResumes} /></div> : null}
              </TabSection>
              <AnswerLayout summaries={summaries} initial={firstOpen}>
                <TabSection tab={["basics", "experience", "answers"]} className="flex max-w-3xl flex-col gap-6">
                  <ProfileForm
                    defaults={{
                      fullName: profile?.resumeData.basics.fullName ?? session.name,
                      email: profile?.resumeData.basics.email ?? session.email,
                      profile,
                    }}
                    unset={[...unset]}
                    stopped={stopped}
                  />
                </TabSection>
                <TabSection tab="answers">
                  <AnswerGroup id="runs" note="What you filled in yourself when a run needed you. The same question is answered this way next time.">
                    <LearnedAnswers userId={session.userId} />
                    <Corrections userId={session.userId} />
                  </AnswerGroup>
                </TabSection>
              </AnswerLayout>
              <TabSection tab="experience" className="flex max-w-3xl flex-col gap-3">
                <ResumeDetails userId={session.userId} />
              </TabSection>
            </div>
          )}
          <TabSection tab="automation" className="flex max-w-3xl flex-col gap-6">
            <VacationForm key={`${vacation.on}-${vacation.until ?? ""}`} on={vacation.on} until={vacation.until} />
            <SettingsGroup title="Applying for you">
              <SubmitLockForm key={String(submitLock)} locked={submitLock} />
              <AutoSubmitForm {...autoSubmit} neverSubmitted={NEVER_AUTO_SUBMITTED} />
              <FirstHourForm settings={firstHour} />
              <CompanyCapForm cap={companyCap} />
              <FeatureCard collapsible level={3} title="Daily run limit" status={`${runsUsed} of ${runCap} used today`}>
                <RunCapForm cap={runCap} used={runsUsed} />
              </FeatureCard>
            </SettingsGroup>
            <SettingsGroup title="Timing">
              <XrayForm {...xray} />
              <KeepOpenForm seconds={hold.keepOpenSeconds} />
              <OvernightForm settings={overnight} held={held} lastNight={lastNight} timeZones={Intl.supportedValuesOf("timeZone")} />
            </SettingsGroup>
            <SettingsGroup title="Resume and letters">
              {demo.on ? (
                <FeatureCard level={3} title="Tailored resumes and cover letters" status={`Tailoring ${tailoring ? (tailorAuto ? "on · used automatically, without you reading them" : "on · you approve each one") : "off"}. Hidden in demo mode.`} />
              ) : (
                <>
                  <TailorSettings enabled={tailoring} autoUse={tailorAuto} />
                  <CoverLetterSettings settings={coverSettings} />
                </>
              )}
            </SettingsGroup>
            <SettingsGroup title="Notifications">
              <PhoneApp vapidPublicKey={loadPushEnv().vapid?.publicKey ?? null} enabled={pushEnabled} />
            </SettingsGroup>
            <SettingsGroup title="Privacy">
              <PrivacySection settings={demoSettings} />
              <FeatureCard
                level={3}
                title="Your data"
                status="What is saved, who can read it, what goes to AI, and deleting your account."
                action={<Link href="/your-data" className={buttonClass("secondary")}>Open</Link>}
              />
              <AppearanceSection />
            </SettingsGroup>
            <SettingsGroup title="Accounts">
              <WorkdayAccounts
                accounts={demo.mask(workdayAccounts)}
                alias={demo.on ? null : workdayAlias}
                profileEmail={demo.mask(profile?.resumeData.basics.email ?? session.email)}
                demo={demo.on}
                auto={workdayAuto}
                vaultReady={usableVaultKeyring() !== null}
              />
              <VerificationInbox
                connection={mail ? { address: demo.mask(mail.address), enabled: mail.enabled, status: mail.status } : null}
                ready={usableVaultKeyring() !== null}
                demo={demo.on}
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
