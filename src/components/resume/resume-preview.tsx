import { buttonClass } from "@/components/ui/button";
import { formatMonth, type SourceResume } from "@/domain/resume-facts";
import { templateSkills } from "@/lib/resume-pdf";

const heading = "mb-1 mt-4 border-b border-black pb-0.5 text-[0.8125rem] font-bold uppercase tracking-wider";
const row = "flex flex-wrap justify-between gap-x-3";

/**
 * The profile as the resume template lays it out: Education, Experience, Projects, Technical Skills, and no location.
 * It is a reading aid built from saved data, not the uploaded file. Paper stays white in dark mode.
 */
export function ResumePreview({ source }: { source: SourceResume }) {
  const { basics, education, experience, projects, skills } = source;
  const contact = [basics.email, basics.phone, ...basics.links.map((l) => l.label || l.url)].filter(Boolean);
  return (
    <div className="flex flex-col gap-3">
    {/* A plain link: the route serves the same data as below (masked in demo mode). */}
    <a className={buttonClass("secondary", "self-start")} href="/api/profile/resume-preview" download>Download PDF</a>
      <div className="mx-auto w-full max-w-[40rem] break-words rounded bg-white px-6 py-8 font-serif text-sm leading-snug text-[#111] shadow-md sm:px-12 sm:py-10">
        <p className="text-center text-2xl font-bold">{basics.fullName}</p>
        <p className="mt-1 text-center text-[0.8125rem] text-[#333]">{contact.join(" · ")}</p>

        {education.length > 0 ? (
          <>
            <p className={heading}>Education</p>
            {education.map((e, i) => (
              <div key={i} className="mb-2">
                <div className={row}><b>{e.institution}</b><span>{e.endDate ? formatMonth(e.endDate) : ""}</span></div>
                <p className="italic">{[e.degree, e.field].filter(Boolean).join(", ")}</p>
              </div>
            ))}
          </>
        ) : null}

        {experience.length > 0 ? (
          <>
            <p className={heading}>Experience</p>
            {experience.map((e) => (
              <div key={e.id} className="mb-2">
                <div className={row}><b>{e.company}</b><span>{e.dates.replace(" - ", " – ")}</span></div>
                <p className="italic">{e.title}</p>
                <ul className="list-disc pl-5">{e.bullets.map((b, j) => <li key={j}>{b.text}</li>)}</ul>
              </div>
            ))}
          </>
        ) : null}

        {projects.length > 0 ? (
          <>
            <p className={heading}>Projects</p>
            {projects.map((p) => (
              <div key={p.id} className="mb-1.5">
                <p><b>{p.name}</b>{p.technologies.length > 0 ? <> | <i>{p.technologies.join(", ")}</i></> : null}</p>
                <ul className="list-disc pl-5">{p.bullets.map((b, j) => <li key={j}>{b.text}</li>)}</ul>
              </div>
            ))}
          </>
        ) : null}

        {skills.length > 0 ? (
          <>
            <p className={heading}>Technical Skills</p>
            {templateSkills(skills).map((s) => (
              <p key={s.label}><b>{s.label}{s.keywords.length > 0 ? ": " : ""}</b>{s.keywords.join(", ")}</p>
            ))}
          </>
        ) : null}
      </div>
    </div>
  );
}
