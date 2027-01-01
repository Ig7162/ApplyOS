import { NotesForm } from "@/components/applications/notes-form";
import { FeatureCard } from "@/components/ui/feature-card";
import { db } from "@/db";
import { loadDemo } from "@/db/demo-mode";
import { getNotes } from "@/db/notes";

export async function NotesCard({ userId, applicationId }: { userId: string; applicationId: string }) {
  const saved = await getNotes(db, userId, applicationId);
  if (!saved) return null;
  const demo = await loadDemo(db, userId);
  const { note, tags } = demo.mask(saved);
  const status = [tags.join(", "), note ? "Has a note" : ""].filter(Boolean).join(" · ") || "Nothing yet";
  return (
    <div className="mt-4">
      <FeatureCard collapsible id="notes" title="Notes and tags" status={status}>
        {demo.on ? (
          <p className="whitespace-pre-wrap text-sm">{note ?? "No note."}</p>
        ) : (
          <NotesForm applicationId={applicationId} note={note ?? ""} tags={tags.join(", ")} />
        )}
      </FeatureCard>
    </div>
  );
}
