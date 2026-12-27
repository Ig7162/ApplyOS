import { buttonClass } from "@/components/ui/button";
import { FeatureCard } from "@/components/ui/feature-card";
import type { DraftView } from "@/lib/tailor-view";

/**
 * The tailored resume in demo mode: read only, from an already masked draft. The editor autosaves, so it is never shown
 * stand-in text. The preview route renders with the demo identity.
 */
export function DemoTailoredCard({ draft }: { draft: DraftView | null }) {
  const entries = draft
    ? [
        ...draft.content.experience.map((e) => ({ id: e.id, title: `${e.title}, ${e.company}`, dates: e.dates, bullets: e.bullets })),
        ...draft.content.projects.map((p) => ({ id: p.id, title: p.name, dates: "", bullets: p.bullets })),
      ]
    : [];
  const src = draft ? `/api/tailored-resumes/${draft.rowId}/preview?v=${draft.version}&demo=1` : null;
  return (
    <FeatureCard collapsible id="tailored-resume" title="Tailored resume" status="Demo mode: turn it off to write, edit or approve a resume.">
      {draft && src ? (
        <>
          {entries.map((e) => (
            <section key={e.id} className="flex flex-col gap-1 text-sm">
              <h3 className="font-semibold">
                {e.title} <span className="font-normal text-muted">{e.dates}</span>
              </h3>
              <ul className="list-disc pl-5">
                {e.bullets.map((b) => <li key={b.source} className="break-words">{b.text}</li>)}
              </ul>
            </section>
          ))}
          <iframe src={src} title="Resume PDF preview" className="h-[800px] w-full rounded-[10px] border border-line-strong bg-white max-sm:h-[60vh]" />
          <a className={buttonClass("ghost", "self-start")} href={src} target="_blank" rel="noopener noreferrer">Open PDF in new tab</a>
        </>
      ) : (
        <p className="text-sm text-muted">No tailored resume yet.</p>
      )}
    </FeatureCard>
  );
}
