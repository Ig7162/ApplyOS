import { ResumeChoiceForm } from "@/components/applications/resume-choice-form";
import { FeatureCard } from "@/components/ui/feature-card";
import { db } from "@/db";
import { resumeForJob } from "@/db/base-resumes";
import { loadDemo } from "@/db/demo-mode";
import { resumeText } from "@/lib/resume-text";
import { getStorage } from "@/lib/storage-server";

/** Which resume file goes with this job, shown before it is filled. Nothing when there is only the main one. */
export async function ResumeChoiceCard({ userId, applicationId }: { userId: string; applicationId: string }) {
  const found = await resumeForJob(db, userId, applicationId, async (key) => {
    const bytes = await getStorage().get(key);
    return bytes ? resumeText(bytes) : "";
  });
  if (!found) return null;
  const demo = await loadDemo(db, userId);
  const { pick, options } = demo.mask({ pick: found.pick, options: found.options.map((o) => ({ id: o.id, label: o.label })) });
  return (
    <FeatureCard collapsible title="Resume file" status={`${pick.label} · ${pick.why}`}>
      {demo.on ? null : <ResumeChoiceForm applicationId={applicationId} choice={found.choice ?? ""} options={options} />}
      <p className="text-sm text-muted">A tailored resume you approved is used instead. A change applies the next time the form is filled.</p>
    </FeatureCard>
  );
}
