"use client";

import { useActionState, useState, useTransition } from "react";
import { finishPlanAction, makeCompanyPlanAction, makePlanAction, queueBestAction, saveRepoAction, toggleStepAction, type SkillFormState } from "@/app/skills/actions";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";

function Outcome({ state }: { state: SkillFormState }) {
  return (
    <>
      {state.message ? <p role="status" className="text-sm text-muted">{state.message}</p> : null}
      {state.error ? <p role="alert" className="text-sm text-danger-ink">{state.error}</p> : null}
    </>
  );
}

export function MakePlanForm({ skill, primary = false }: { skill: string; primary?: boolean }) {
  const [state, action, pending] = useActionState<SkillFormState, FormData>(makePlanAction, {});
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="skill" value={skill} />
      <Button type="submit" variant={primary ? "primary" : "secondary"} disabled={pending} className="self-start">Make a plan<span className="sr-only"> for {skill}</span></Button>
      <Outcome state={state} />
    </form>
  );
}

export function CompanyPlanForm({ choices, skills, selected }: { choices: { ref: string; company: string }[]; skills: string[]; selected: string }) {
  const [state, action, pending] = useActionState<SkillFormState, FormData>(makeCompanyPlanAction, {});
  return (
    <form action={action} className="flex flex-col gap-3">
      <label className="flex flex-col gap-1 text-sm font-medium">
        Company
        <select name="company" required defaultValue={selected} className={fieldClass}>
          <option value="">Choose one</option>
          {choices.map((c) => (
            <option key={c.ref} value={c.ref}>{c.company}</option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-sm font-medium">
        Skill to practise
        <select name="skill" className={fieldClass}>
          {skills.map((s) => (
            <option key={s} value={s}>{s}</option>
          ))}
          <option value="">No specific skill (their stack that you already have)</option>
        </select>
      </label>
      <Button type="submit" variant="secondary" disabled={pending} className="self-start">Build it for this company</Button>
      <Outcome state={state} />
    </form>
  );
}

export function Checklist({ id, steps, checked, locked }: { id: string; steps: string[]; checked: number[]; locked: boolean }) {
  const [done, setDone] = useState(() => new Set(checked));
  const [failed, setFailed] = useState(false);
  const [, start] = useTransition();
  const toggle = (step: number, on: boolean) => {
    const apply = (value: boolean) =>
      setDone((prev) => {
        const next = new Set(prev);
        if (value) next.add(step);
        else next.delete(step);
        return next;
      });
    apply(on);
    start(async () => {
      const saved = await toggleStepAction(id, step, on);
      setFailed(!saved);
      if (!saved) apply(!on);
    });
  };
  return (
    <>
      <ul className="flex flex-col gap-1">
        {steps.map((s, i) => (
          <li key={i}>
            <label className="flex min-h-11 items-center gap-3 text-sm">
              <input type="checkbox" className="size-5 shrink-0" checked={done.has(i)} disabled={locked} onChange={(e) => toggle(i, e.target.checked)} />
              <span className="break-words">{s}</span>
            </label>
          </li>
        ))}
      </ul>
      {failed ? <p role="alert" className="text-sm text-danger-ink">That tick could not be saved.</p> : null}
    </>
  );
}

export function RepoForm({ id, repoUrl }: { id: string; repoUrl: string | null }) {
  const [state, action, pending] = useActionState<SkillFormState, FormData>(saveRepoAction, {});
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="id" value={id} />
      <label className="flex flex-col gap-1 text-sm">
        Repository link (optional)
        <input type="url" name="repoUrl" defaultValue={repoUrl ?? ""} placeholder="https://github.com/you/project" className={fieldClass} />
      </label>
      <Button type="submit" disabled={pending} className="self-start">Save link</Button>
      <Outcome state={state} />
    </form>
  );
}

export function FinishForm({ id, skill }: { id: string; skill: string }) {
  const [state, action, pending] = useActionState<SkillFormState, FormData>(finishPlanAction, {});
  // Controlled, so a warning or an error never wipes what was typed.
  const [name, setName] = useState("");
  const [bullets, setBullets] = useState(["", "", ""]);
  const [confirmed, setConfirmed] = useState(false);
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="seen" value={state.seen ?? ""} />
      <label className="flex flex-col gap-1 text-sm">
        Project name
        <input name="projectName" required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} className={fieldClass} />
      </label>
      {bullets.map((value, i) => (
        <label key={i} className="flex flex-col gap-1 text-sm">
          {i === 0 ? "What did you build? Your own words." : `Another bullet (optional)`}
          <textarea
            name={`bullet${i}`}
            rows={2}
            maxLength={600}
            required={i === 0}
            value={value}
            onChange={(e) => setBullets((all) => all.map((b, j) => (j === i ? e.target.value : b)))}
            className={fieldClass}
          />
        </label>
      ))}
      <label className="flex min-h-11 items-center gap-3 text-sm">
        <input type="checkbox" name="confirmed" required className="size-5 shrink-0" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
        <span>I did this work and can talk about {skill} in an interview.</span>
      </label>
      {state.warnings?.length ? (
        <div className="rounded-xl bg-warn p-3 text-sm text-warn-ink">
          <ul className="list-disc pl-5">
            {state.warnings.map((w, i) => <li key={i}>{w}</li>)}
          </ul>
          <p className="mt-2">Edit them, or press the button again to keep them as written.</p>
        </div>
      ) : null}
      <Button type="submit" variant="primary" disabled={pending} className="self-start">I finished it</Button>
      <Outcome state={state} />
    </form>
  );
}

export function QueueBestForm({ id, count }: { id: string; count: number }) {
  const [state, action, pending] = useActionState<SkillFormState, FormData>(queueBestAction, {});
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="id" value={id} />
      {count > 0 ? <Button type="submit" variant="primary" disabled={pending} className="self-start">Queue the best {count}</Button> : null}
      <Outcome state={state} />
    </form>
  );
}
