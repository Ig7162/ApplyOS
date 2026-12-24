"use client";

import { useActionState, useState } from "react";
import { saveFactsAction, type TailorActionState } from "@/app/resume-tailor/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cardClass } from "@/components/ui/card";
import { fieldClass as field } from "@/components/ui/field";
import { hasNumber } from "@/domain/resume-numbers";
import { suggestTechnologies } from "@/domain/resume-suggest";

const card = "flex min-w-0 flex-col gap-3 rounded-xl border border-line p-3";
const chip = "inline-flex min-h-11 items-center gap-2 rounded-full border px-4 text-sm";

interface Bullet {
  text: string;
  impact: string;
}
interface Project {
  name: string;
  technologies: string[];
  bullets: Bullet[];
}
interface Props {
  hasProfile: boolean;
  work: { key: string; label: string; technologies: string[]; bullets: Bullet[] }[];
  projects: Project[];
}

const Status = ({ state }: { state: TailorActionState }) =>
  state.error ? <p role="alert" className="text-sm text-danger-ink">{state.error}</p> : state.message ? <p role="status" className="text-sm text-link">{state.message}</p> : null;

/** A badge when the bullet already has a number; otherwise an optional, collapsed box for one. */
function BulletRow({ name, bullet }: { name: string; bullet: Bullet }) {
  const measured = hasNumber(bullet.text);
  return (
    <li className="flex flex-col items-start gap-1 text-sm">
      <span className="text-muted">{bullet.text}</span>
      {measured ? <Badge variant="active">Has a number</Badge> : null}
      {!measured || bullet.impact ? (
        <details className="w-full" open={bullet.impact !== ""}>
          <summary className="flex min-h-11 cursor-pointer items-center font-medium text-link">Add a metric (optional)</summary>
          <input name={name} defaultValue={bullet.impact} maxLength={300} aria-label={`Metric for: ${bullet.text}`} placeholder="For example: cut CI time from 20 to 8 min" className={field} />
        </details>
      ) : null}
    </li>
  );
}

/** Saved technologies as removable chips; suggestions from the bullets are added one click at a time. Posts a comma list. */
function Technologies({ name, initial, bullets, of }: { name: string; initial: string[]; bullets: string[]; of: string }) {
  const [list, setList] = useState(initial);
  const [draft, setDraft] = useState("");
  const [asked, setAsked] = useState(false);
  const add = (values: string[]) =>
    setList((current) => {
      const next = [...current];
      for (const value of values.map((v) => v.trim().slice(0, 40)).filter(Boolean)) {
        if (!next.some((n) => n.toLowerCase() === value.toLowerCase())) next.push(value);
      }
      return next.slice(0, 25);
    });
  const addDraft = () => {
    add(draft.split(","));
    setDraft("");
  };
  const suggestions = asked ? suggestTechnologies(bullets, list) : [];
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm font-medium">Technologies</p>
      {/* What is typed but not yet added is saved too. */}
      <input type="hidden" name={name} value={[...list, draft].join(",")} />
      {list.length > 0 ? (
        <ul className="flex flex-wrap gap-2">
          {list.map((t) => (
            <li key={t}>
              <button type="button" className={`${chip} border-line-strong bg-soft`} onClick={() => setList(list.filter((x) => x !== t))} aria-label={`Remove ${t} from ${of}`}>
                {t} <span aria-hidden="true">×</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">None added.</p>
      )}
      <div className="flex gap-2">
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              addDraft();
            }
          }}
          aria-label={`Add a technology to ${of}`}
          placeholder="Add a technology"
          className={field}
        />
        <Button onClick={addDraft}>Add</Button>
      </div>
      <Button variant="ghost" className="self-start" onClick={() => setAsked(true)}>Suggest from my bullets</Button>
      {asked ? (
        <div role="status" className="flex flex-col gap-2">
          {suggestions.length === 0 ? (
            <p className="text-sm text-muted">Nothing new found in these bullets.</p>
          ) : (
            <>
              <p className="text-sm text-muted">Click to add the ones you used, then save.</p>
              <ul className="flex flex-wrap gap-2">
                {suggestions.map((t) => (
                  <li key={t}>
                    <button type="button" className={`${chip} border-dashed border-line-strong text-link`} onClick={() => add([t])}>+ {t}</button>
                  </li>
                ))}
              </ul>
              {suggestions.length > 1 ? <Button variant="ghost" className="self-start" onClick={() => add(suggestions)}>Add all</Button> : null}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

function ProjectFields({ index, project }: { index: number; project: Project }) {
  const [text, setText] = useState(project.bullets.map((b) => b.text).join("\n"));
  const lines = text.split("\n").map((l) => l.trim());
  return (
    <fieldset className={card}>
      <input name={`project.${index}.name`} defaultValue={project.name} maxLength={100} placeholder="Project name (clear it to remove)" aria-label="Project name" className={field} />
      <textarea name={`project.${index}.bullets`} value={text} onChange={(e) => setText(e.target.value)} rows={3} placeholder="One bullet per line" aria-label="Project bullets" className={field} />
      <ul className="flex flex-col gap-3">
        {lines.map((line, j) => {
          const saved = project.bullets[j];
          return line ? <BulletRow key={j} name={`project.${index}.impact.${j}`} bullet={{ text: line, impact: saved?.impact ?? "" }} /> : null;
        })}
      </ul>
      <Technologies name={`project.${index}.technologies`} initial={project.technologies} bullets={lines} of={project.name || "this project"} />
    </fieldset>
  );
}

export function FactsForm({ hasProfile, work, projects }: Props) {
  const [facts, factsAction, saving] = useActionState(saveFactsAction, {});
  const [extra, setExtra] = useState(0);
  const rows = [...projects, ...Array.from({ length: extra }, (): Project => ({ name: "", technologies: [], bullets: [] }))];

  return (
    <section id="facts" aria-labelledby="facts-title" className={`${cardClass} flex flex-col gap-4`}>
      <h2 id="facts-title" className="text-lg font-semibold">Facts for tailored resumes</h2>
      <p className="text-sm">Tailored resumes can only use numbers and technologies that appear here or in your bullets, so they never invent anything.</p>
      {!hasProfile ? (
        <p className="text-sm text-muted">Save your profile first.</p>
      ) : (
        <form action={factsAction} className="flex flex-col gap-4">
          {work.map((w, i) => (
            <fieldset key={w.key} className={card}>
              <legend className="px-1 text-sm font-medium">{w.label}</legend>
              <input type="hidden" name="workKey" value={w.key} />
              <ul className="flex flex-col gap-3">
                {w.bullets.map((b, j) => (
                  <BulletRow key={j} name={`work.${i}.impact.${j}`} bullet={b} />
                ))}
              </ul>
              <Technologies name={`work.${i}.technologies`} initial={w.technologies} bullets={w.bullets.map((b) => b.text)} of={w.label} />
            </fieldset>
          ))}
          <h3 className="text-sm font-semibold">Projects</h3>
          {rows.map((p, i) => (
            <ProjectFields key={i} index={i} project={p} />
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
