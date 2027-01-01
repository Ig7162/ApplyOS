"use client";

import { useActionState } from "react";
import { saveAnswerAction, type SetupFormState } from "@/app/setup/actions";
import { buttonClass } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import type { CatalogEntry, SetupInputType } from "@/domain/setup-catalog";

/** One answer per line (as domain/setup-catalog.ts, which is too much to send to the browser). */
const LINES: ReadonlySet<SetupInputType> = new Set(["technologies", "ratings", "industries", "startMonths"]);

export interface QuestionProps {
  entry: Pick<CatalogEntry, "id" | "question" | "help" | "input" | "options">;
  /** Stored values; null = not set. */
  values: string[] | null;
  /** The saved answer comes from the profile's links. */
  fromProfile?: boolean;
  /** "I don't have one" is the saved answer. */
  none?: boolean;
  /** The profile has a GitHub link that can be used as the portfolio. */
  github?: boolean;
  stopped: number;
}

/** A choice saves on tap: each option is its own submit button. */
function Choices({ options, current, labelledBy, disabled }: { options: ReadonlyArray<{ value: string; label: string }>; current: string | undefined; labelledBy: string; disabled: boolean }) {
  return (
    <div role="group" aria-labelledby={labelledBy} className="flex flex-wrap gap-2">
      {options.map((o) => (
        <button
          key={o.value}
          type="submit"
          name="value"
          value={o.value}
          aria-pressed={current === o.value}
          disabled={disabled}
          className={buttonClass("secondary", "min-w-20 aria-pressed:border-accent aria-pressed:bg-indigo aria-pressed:text-indigo-ink aria-pressed:font-semibold")}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

const YES_NO = [{ value: "yes", label: "Yes" }, { value: "no", label: "No" }];

export function QuestionRow({ entry, values, fromProfile, none, github, stopped }: QuestionProps) {
  const [state, action, pending] = useActionState<SetupFormState, FormData>(saveAnswerAction, {});
  const id = `q-${entry.id}`;
  const current = values?.[0];
  const typed = state.typed ?? (none ? undefined : values)?.join(LINES.has(entry.input) ? "\n" : ", ") ?? "";
  const describedBy = entry.help ? `${id}-help` : undefined;
  const common = { "aria-labelledby": id, "aria-describedby": describedBy, className: fieldClass, name: "value" };
  const save = (
    <button type="submit" disabled={pending} className={buttonClass("secondary", "shrink-0")}>Save</button>
  );

  let control;
  if (entry.input === "yesno" || entry.input === "onlyYes") control = <Choices options={YES_NO} current={current} labelledBy={id} disabled={pending} />;
  else if (entry.input === "choice") control = <Choices options={entry.options ?? []} current={current} labelledBy={id} disabled={pending} />;
  else if (entry.input === "multi") {
    control = (
      <div className="flex flex-col gap-2 sm:flex-row">
        {[0, 1, 2].map((i) => (
          <select key={`${i}-${values?.[i] ?? ""}`} name="value" aria-label={`${entry.question} ${i + 1}`} defaultValue={values?.[i] ?? ""} className={fieldClass}>
            <option value="">{i === 0 ? "Choose" : "Add another"}</option>
            {entry.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        ))}
        {save}
      </div>
    );
  } else if (entry.input === "deadline") {
    control = (
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" name="value" value="no" aria-pressed={current === "no"} disabled={pending} className={buttonClass("secondary", "aria-pressed:border-accent aria-pressed:bg-indigo aria-pressed:text-indigo-ink")}>No deadline</button>
        <input type="date" name="value" aria-label="Deadline date" defaultValue={values?.[1] ?? ""} className={`${fieldClass} !w-auto`} />
        {save}
      </div>
    );
  } else if (LINES.has(entry.input)) {
    control = (
      <div className="flex flex-col items-start gap-2">
        <textarea key={typed} {...common} rows={4} defaultValue={typed} />
        {save}
      </div>
    );
  } else {
    const type = entry.input === "date" ? "date" : entry.input === "number" ? "number" : entry.input === "url" ? "url" : "text";
    control = (
      <div className="flex gap-2">
        <input key={typed} {...common} type={type} min={type === "number" ? 0 : undefined} defaultValue={typed} />
        {save}
      </div>
    );
  }

  // A second form, so the link box's own check does not stand in the way of a tap.
  const taps = entry.id !== "portfolioUrl" || fromProfile ? null : (
    <form action={action} className="flex flex-wrap gap-2">
      <input type="hidden" name="id" value={entry.id} />
      {github ? <button type="submit" name="value" value="github" disabled={pending} className={buttonClass("secondary")}>Use my GitHub link</button> : null}
      <button type="submit" name="value" value="none" aria-pressed={none === true} disabled={pending} className={buttonClass("secondary", "aria-pressed:border-accent aria-pressed:bg-indigo aria-pressed:text-indigo-ink aria-pressed:font-semibold")}>I don&apos;t have one</button>
    </form>
  );

  return (
    <li className="flex flex-col gap-2.5 p-4 sm:p-5">
      <div>
        <p id={id} className="text-[0.9375rem] font-medium">{entry.question}</p>
        {entry.help ? <p id={describedBy} className="mt-0.5 text-[0.8125rem] text-muted">{entry.help}</p> : null}
        {stopped > 0 && !values ? <p className="mt-1 text-[0.8125rem] text-warn-ink">Stopped {stopped === 1 ? "a recent run" : `${stopped} recent runs`}</p> : null}
      </div>
      {fromProfile ? (
        <p className="break-all text-sm text-muted">{current} (from your profile)</p>
      ) : (
        <form action={action} className="flex flex-col gap-2">
          <input type="hidden" name="id" value={entry.id} />
          {control}
          <div className="flex min-h-5 flex-wrap items-center gap-x-3 text-[0.8125rem]">
            <span role="status" className={state.error ? "text-danger-ink" : "text-muted"}>
              {pending ? "Saving…" : state.error ?? (values ? "Saved" : "Not set")}
            </span>
            {values ? <button type="submit" name="clear" value="1" formNoValidate className="tap min-h-11 text-link">Clear answer</button> : null}
          </div>
        </form>
      )}
      {taps}
    </li>
  );
}
