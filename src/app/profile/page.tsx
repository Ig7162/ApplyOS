import Link from "next/link";
import { db } from "@/db";
import { getDefaultProfile } from "@/db/profiles";
import { ProfileForm } from "@/components/profile/profile-form";
import { ResumeUpload } from "@/components/profile/resume-upload";
import { verifySession } from "@/lib/session";
import { signStorageKey } from "@/lib/storage";
import { storageSigningSecret } from "@/lib/storage-server";

export default async function ProfilePage() {
  const session = await verifySession();
  const profile = await getDefaultProfile(db, session.userId);
  const resumeUrl = profile?.baseResumeKey
    ? `/api/files/${signStorageKey(storageSigningSecret(), profile.baseResumeKey, 300)}`
    : null;

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-8 p-8">
      <header className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Profile &amp; resume</h1>
        <Link href="/dashboard" className="text-sm underline">Back to dashboard</Link>
      </header>
      <ProfileForm
        defaults={{
          fullName: profile?.resumeData.basics.fullName ?? session.name,
          email: profile?.resumeData.basics.email ?? session.email,
          profile,
        }}
      />
      <ResumeUpload hasProfile={Boolean(profile)} resumeUrl={resumeUrl} />
    </main>
  );
}
