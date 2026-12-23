"use client";

import { useActionState, useState } from "react";
import { saveFactsAction, type TailorActionState } from "@/app/resume-tailor/actions";
import { Button } from "@/components/ui/button";
import { cardClass } from "@/components/ui/card";
import { fieldClass as field } from "@/components/ui/field";

const card = "flex flex-col gap-2 rounded-xl border border-line p-3";

interface Bullet {
  text: string;
  impact: string;
}
interface Props {
  hasProfile: boolean;
  work: { key: string; label: string; technologies: string; bullets: Bullet[] }[];
  projects: { name: string; technologies: string; bullets: Bullet[] }[];
}

const Status = ({ state }: { state: TailorActionState }) =>
  state.error ? <p role="alert" className="text-sm text-danger-ink">{state.error}</p> : state.message ? <p role="status" className="text-sm text-link">{state.message}</p> : null;

const Impact = ({ name, bullet }: { name: string; bullet: Bullet }) => (
  <label className="flex flex-col gap-1 text-sm">
    <span className="text-muted">{bullet.text}</span>
    <input name={name} defaultValue={bullet.impact} maxLength={300} placeholder="Impact, e.g. cut CI time from 20 to 8 min" className={field} />
  </label>
);

export function FactsForm({ hasProfile, work, projects }: Props) {
  const [facts, factsAction, saving] = useActionState(saveFactsAction, {});
  const [extra, setExtra] = useState(0);
  const rows = [...projects, ...Array.from({ length: extra }, () => ({ name: "", technologies: "", bullets: [] as Bullet[] }))];

  return (
    <section id="facts" aria-labelledby="facts-title" className={`${cardClass} flex flex-col gap-4`}>
      <h2 id="facts-title" className="text-lg font-semibold">Resume facts</h2>
      {!hasProfile ? (
        <p className="text-sm text-muted">Save your profile to add technologies and impact facts.</p>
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
            <Button className="self-start" onClick={() => setExtra(extra + 1)}>Add project</Button>
          ) : null}
          <Button type="submit" variant="primary" className="self-start" disabled={saving}>Save facts</Button>
          <Status state={facts} />
        </form>
      )}
    </section>
  );
}
