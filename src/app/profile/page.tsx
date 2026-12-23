import { Suspense } from "react";
import { PageSkeleton } from "@/components/page-skeleton";
import Link from "next/link";
import { db } from "@/db";
import { EeoKeyMissingError } from "@/db/eeo-storage";
import { getDefaultProfile, type EditableProfile } from "@/db/profiles";
import { getAutoSubmitSettings } from "@/db/submissions";
import { getParkAfterMinutes } from "@/db/prepared";
import { ParkAfterForm } from "@/components/profile/park-after-form";
import { NEVER_AUTO_SUBMITTED } from "@/domain/auto-submit-gate";
import { AutoSubmitForm } from "@/components/profile/auto-submit-form";
import { LearnedAnswers } from "@/components/profile/learned-answers";
import { PhoneApp } from "@/components/profile/phone-app";
import { getPushEnabled } from "@/db/push-subscriptions";
import { loadPushEnv } from "@/lib/push-env";
import { PortfolioSection } from "@/components/profile/portfolio-section";
import { ProfileForm } from "@/components/profile/profile-form";
import { ResumeUpload } from "@/components/profile/resume-upload";
import { ProfileTailoring } from "@/components/resume/profile-tailoring";
import { verifySession } from "@/lib/session";
import { signStorageKey } from "@/lib/storage";
import { storageSigningSecret } from "@/lib/storage-server";

async function ProfileContent() {
  const session = await verifySession();
  let profile: EditableProfile | null;
  try {
    profile = await getDefaultProfile(db, session.userId);
  } catch (err) {
    if (!(err instanceof EeoKeyMissingError)) throw err;
    return (
      <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-4 p-8">
        <h1 className="text-2xl font-semibold">Profile &amp; resume</h1>
        <p role="alert" className="text-sm text-red-600">
          Your saved EEO answers are encrypted, but EEO_ENCRYPTION_KEY is missing on the server, so the profile can&apos;t be opened.
          Put the key back in .env and restart the app. Without the original key those answers cannot be recovered.
        </p>
      </main>
    );
  }
  const autoSubmit = await getAutoSubmitSettings(db, session.userId);
  const parkAfter = await getParkAfterMinutes(db, session.userId);
  const pushEnabled = await getPushEnabled(db, session.userId);
  const resumeUrl = profile?.baseResumeKey
    ? `/api/files/${signStorageKey(storageSigningSecret(), profile.baseResumeKey, 300)}`
    : null;

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-8 p-4 pt-14 sm:p-8">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">Profile &amp; resume</h1>
        <nav className="flex gap-4">
          <a href="#phone" className="tap text-sm underline">Phone app</a>
          <Link href="/dashboard" className="tap text-sm underline">Back to dashboard</Link>
        </nav>
      </header>
      <ProfileForm
        defaults={{
          fullName: profile?.resumeData.basics.fullName ?? session.name,
          email: profile?.resumeData.basics.email ?? session.email,
          profile,
        }}
      />
      <ResumeUpload hasProfile={Boolean(profile)} resumeUrl={resumeUrl} />
      <ProfileTailoring userId={session.userId} />
      <PortfolioSection />
      <AutoSubmitForm {...autoSubmit} neverSubmitted={NEVER_AUTO_SUBMITTED} />
      <ParkAfterForm minutes={parkAfter} />
      <LearnedAnswers userId={session.userId} />
      <PhoneApp vapidPublicKey={loadPushEnv().vapid?.publicKey ?? null} enabled={pushEnabled} />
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
