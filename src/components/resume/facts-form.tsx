"use client";

import { useActionState, useState } from "react";
import { saveFactsAction, setTailoringAction, type TailorActionState } from "@/app/resume-tailor/actions";

const field = "w-full rounded-md border border-zinc-300 bg-transparent p-2 text-sm dark:border-zinc-700";
const button = "self-start rounded-md border border-zinc-300 px-3 py-1.5 text-sm font-medium disabled:opacity-50 dark:border-zinc-700";
const card = "flex flex-col gap-2 rounded-lg border border-zinc-200 p-3 dark:border-zinc-800";

interface Bullet {
  text: string;
  impact: string;
}
interface Props {
  enabled: boolean;
  autoUse: boolean;
  hasProfile: boolean;
  work: { key: string; label: string; technologies: string; bullets: Bullet[] }[];
  projects: { name: string; technologies: string; bullets: Bullet[] }[];
}

const Status = ({ state }: { state: TailorActionState }) =>
  state.error ? <p role="alert" className="text-sm text-red-600">{state.error}</p> : state.message ? <p role="status" className="text-sm text-green-700">{state.message}</p> : null;

const Impact = ({ name, bullet }: { name: string; bullet: Bullet }) => (
  <label className="flex flex-col gap-1 text-sm">
    <span className="text-zinc-500">{bullet.text}</span>
    <input name={name} defaultValue={bullet.impact} maxLength={300} placeholder="Impact, e.g. cut CI time from 20 to 8 min" className={field} />
  </label>
);

export function FactsForm({ enabled, autoUse, hasProfile, work, projects }: Props) {
  const [toggle, toggleAction, toggling] = useActionState(setTailoringAction, {});
  const [facts, factsAction, saving] = useActionState(saveFactsAction, {});
  const [extra, setExtra] = useState(0);
  const [tailorOn, setTailorOn] = useState(enabled);
  const rows = [...projects, ...Array.from({ length: extra }, () => ({ name: "", technologies: "", bullets: [] as Bullet[] }))];

  return (
    <section aria-labelledby="tailoring-title" className="flex flex-col gap-4">
      <h2 id="tailoring-title" className="text-lg font-semibold">Tailored resumes</h2>
      <form action={toggleAction} className="flex flex-col gap-2">
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="tailorResume" defaultChecked={enabled} onChange={(e) => setTailorOn(e.target.checked)} /> Tailor my resume for each job
        </label>
        <p className="text-xs text-zinc-500">Your resume content (not your email or phone) is sent to the AI provider. Nothing tailored is uploaded until you approve it, unless you switch on the option below.</p>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="autoUse" defaultChecked={autoUse} disabled={!tailorOn} /> Tailor and use automatically
        </label>
        <p className="text-xs text-amber-700 dark:text-amber-400">Resumes go out without you reading them first. The checks catch invented numbers and technologies, not vague claims.</p>
        <button type="submit" className={button} disabled={toggling}>Save setting</button>
        <Status state={toggle} />
      </form>
      {!hasProfile ? (
        <p className="text-sm text-zinc-500">Save your profile to add technologies and impact facts.</p>
      ) : (
        <form action={factsAction} className="flex flex-col gap-4">
          <h3 className="text-sm font-semibold">Technologies and impact (the only source of numbers)</h3>
          {work.map((w, i) => (
            <fieldset key={w.key} className={card}>
              <legend className="px-1 text-sm font-medium">{w.label}</legend>
              <input type="hidden" name="workKey" value={w.key} />
              <input name={`work.${i}.technologies`} defaultValue={w.technologies} placeholder="Technologies, comma separated" aria-label="Technologies" className={field} />
              {w.bullets.map((b, j) => (
                <Impact key={j} name={`work.${i}.impact.${j}`} bullet={b} />
              ))}
            </fieldset>
          ))}
          <h3 className="text-sm font-semibold">Projects</h3>
          {rows.map((p, i) => (
            <fieldset key={i} className={card}>
              <input name={`project.${i}.name`} defaultValue={p.name} maxLength={100} placeholder="Project name (clear it to remove)" aria-label="Project name" className={field} />
              <input name={`project.${i}.technologies`} defaultValue={p.technologies} placeholder="Technologies, comma separated" aria-label="Project technologies" className={field} />
              <textarea name={`project.${i}.bullets`} defaultValue={p.bullets.map((b) => b.text).join("\n")} rows={3} placeholder="One bullet per line" aria-label="Project bullets" className={field} />
              {p.bullets.map((b, j) => (
                <Impact key={j} name={`project.${i}.impact.${j}`} bullet={b} />
              ))}
            </fieldset>
          ))}
          {rows.length < 10 ? (
            <button type="button" className={button} onClick={() => setExtra(extra + 1)}>Add project</button>
          ) : null}
          <button type="submit" className={button} disabled={saving}>Save facts</button>
          <Status state={facts} />
        </form>
      )}
    </section>
  );
}
