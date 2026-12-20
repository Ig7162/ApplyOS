"use client";

import { useActionState, useState } from "react";
import { saveProfileAction, type ProfileFormState } from "@/app/profile/actions";
import type { EditableProfile } from "@/db/profiles";

const field =
  "w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-black outline-none focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-50";
const legend = "text-lg font-medium";
const box = "flex flex-col gap-3 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800";

const RACES = [
  "American Indian or Alaska Native",
  "Asian",
  "Black or African American",
  "Native Hawaiian or Other Pacific Islander",
  "White",
];

type Defaults = { fullName: string; email: string; profile: EditableProfile | null };

function Field({ label, error, children }: { label: string; error?: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      {label}
      {children}
      {error ? <span role="alert" className="text-red-600">{error}</span> : null}
    </label>
  );
}

/** A list of rows the user can add to and remove from. Rows are keyed so React keeps input state stable. */
function useRows<T>(initial: T[], blank: T) {
  const seed = initial.length ? initial : [];
  const [rows, setRows] = useState(() => seed.map((r, i) => ({ id: i, value: r })));
  const [next, setNext] = useState(seed.length);
  return {
    rows,
    add: () => {
      setRows((r) => [...r, { id: next, value: blank }]);
      setNext((n) => n + 1);
    },
    remove: (id: number) => setRows((r) => r.filter((x) => x.id !== id)),
  };
}

const tri = (v: boolean | undefined) => (v === undefined ? "" : v ? "yes" : "no");

export function ProfileForm({ defaults }: { defaults: Defaults }) {
  const [state, action, pending] = useActionState<ProfileFormState, FormData>(saveProfileAction, {});
  const p = defaults.profile;
  const basics = p?.resumeData.basics;
  const prefs = p?.preferences;
  const eeo = p?.eeoDefaults;
  const err = state.fieldErrors ?? {};
  const [consent, setConsent] = useState(Boolean(eeo?.consentedAt));

  const links = useRows(basics?.links ?? [], { label: "", url: "" });
  const work = useRows(p?.resumeData.work ?? [], {
    company: "", title: "", location: undefined, startDate: "", endDate: null, highlights: [] as string[],
  });
  const edu = useRows(p?.resumeData.education ?? [], { institution: "" } as NonNullable<typeof p>["resumeData"]["education"][number]);

  const skillsText = (p?.resumeData.skills ?? [])
    .map((s) => (s.keywords.length ? `${s.name}: ${s.keywords.join(", ")}` : s.name))
    .join("\n");
  const eeoRace = Array.isArray(eeo?.raceEthnicity) ? eeo.raceEthnicity : [];

  return (
    <form action={action} className="flex flex-col gap-6">
      <fieldset className={box}>
        <legend className={legend}>Basics</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Full name" error={err["basics.fullName"]}>
            <input name="fullName" required defaultValue={defaults.fullName} autoComplete="name" className={field} />
          </Field>
          <Field label="Email" error={err["basics.email"]}>
            <input name="email" type="email" required defaultValue={defaults.email} autoComplete="email" className={field} />
          </Field>
          <Field label="Phone"><input name="phone" defaultValue={basics?.phone} autoComplete="tel" className={field} /></Field>
          <Field label="Country" error={err["basics.location.country"]}>
            <input name="country" required defaultValue={basics?.location.country} autoComplete="country-name" className={field} />
          </Field>
          <Field label="City"><input name="city" defaultValue={basics?.location.city} className={field} /></Field>
          <Field label="State / region"><input name="region" defaultValue={basics?.location.region} className={field} /></Field>
          <Field label="Postal code"><input name="postalCode" defaultValue={basics?.location.postalCode} className={field} /></Field>
        </div>
        <Field label="Summary">
          <textarea name="summary" rows={3} defaultValue={basics?.summary} className={field} />
        </Field>
        <div className="flex flex-col gap-2">
          <span className="text-sm">Links</span>
          {links.rows.map((r, i) => (
            <div key={r.id} className="flex gap-2">
              <input name={`link.${r.id}.label`} placeholder="GitHub" defaultValue={r.value.label} aria-label={`Link ${i + 1} label`} className={field} />
              <input name={`link.${r.id}.url`} placeholder="https://…" defaultValue={r.value.url} aria-label={`Link ${i + 1} URL`} className={field} />
              <button type="button" onClick={() => links.remove(r.id)} className="text-sm underline">Remove</button>
            </div>
          ))}
          {Object.keys(err).some((k) => k.startsWith("basics.links")) ? (
            <span role="alert" className="text-sm text-red-600">Each link needs a full https:// URL.</span>
          ) : null}
          <button type="button" onClick={links.add} className="self-start text-sm underline">Add link</button>
        </div>
      </fieldset>

      <fieldset className={box}>
        <legend className={legend}>Work experience</legend>
        {work.rows.map((r) => (
          <div key={r.id} className="flex flex-col gap-2 rounded-md border border-zinc-200 p-3 dark:border-zinc-800">
            <div className="grid gap-2 sm:grid-cols-2">
              <Field label="Company"><input name={`work.${r.id}.company`} defaultValue={r.value.company} className={field} /></Field>
              <Field label="Title"><input name={`work.${r.id}.title`} defaultValue={r.value.title} className={field} /></Field>
              <Field label="Start" error={err[`work.${work.rows.indexOf(r)}.startDate`]}>
                <input name={`work.${r.id}.startDate`} type="month" defaultValue={r.value.startDate} className={field} />
              </Field>
              <Field label="End (blank if current)">
                <input name={`work.${r.id}.endDate`} type="month" defaultValue={r.value.endDate ?? ""} className={field} />
              </Field>
              <Field label="Location"><input name={`work.${r.id}.location`} defaultValue={r.value.location} className={field} /></Field>
            </div>
            <Field label="Highlights (one per line)">
              <textarea name={`work.${r.id}.highlights`} rows={3} defaultValue={r.value.highlights.join("\n")} className={field} />
            </Field>
            <button type="button" onClick={() => work.remove(r.id)} className="self-start text-sm text-red-600 underline">Remove</button>
          </div>
        ))}
        <button type="button" onClick={work.add} className="self-start text-sm underline">Add position</button>
      </fieldset>

      <fieldset className={box}>
        <legend className={legend}>Education</legend>
        {edu.rows.map((r) => (
          <div key={r.id} className="flex flex-col gap-2 rounded-md border border-zinc-200 p-3 dark:border-zinc-800">
            <div className="grid gap-2 sm:grid-cols-2">
              <Field label="Institution"><input name={`edu.${r.id}.institution`} defaultValue={r.value.institution} className={field} /></Field>
              <Field label="Degree"><input name={`edu.${r.id}.degree`} defaultValue={r.value.degree} className={field} /></Field>
              <Field label="Field of study"><input name={`edu.${r.id}.field`} defaultValue={r.value.field} className={field} /></Field>
              <Field label="GPA"><input name={`edu.${r.id}.gpa`} defaultValue={r.value.gpa} className={field} /></Field>
              <Field label="Start"><input name={`edu.${r.id}.startDate`} type="month" defaultValue={r.value.startDate} className={field} /></Field>
              <Field label="End"><input name={`edu.${r.id}.endDate`} type="month" defaultValue={r.value.endDate} className={field} /></Field>
            </div>
            <button type="button" onClick={() => edu.remove(r.id)} className="self-start text-sm text-red-600 underline">Remove</button>
          </div>
        ))}
        <button type="button" onClick={edu.add} className="self-start text-sm underline">Add education</button>
      </fieldset>

      <fieldset className={box}>
        <legend className={legend}>Skills</legend>
        <Field label="One group per line, e.g. “Languages: TypeScript, Go”">
          <textarea name="skills" rows={4} defaultValue={skillsText} className={field} />
        </Field>
      </fieldset>

      <fieldset className={box}>
        <legend className={legend}>Application preferences</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Work authorization"><input name="workAuthorization" defaultValue={prefs?.workAuthorization} className={field} /></Field>
          <Field label="Requires sponsorship">
            <select name="requiresSponsorship" defaultValue={tri(prefs?.requiresSponsorship)} className={field}>
              <option value="">Not specified</option><option value="yes">Yes</option><option value="no">No</option>
            </select>
          </Field>
          <Field label="Willing to relocate">
            <select name="willingToRelocate" defaultValue={tri(prefs?.willingToRelocate)} className={field}>
              <option value="">Not specified</option><option value="yes">Yes</option><option value="no">No</option>
            </select>
          </Field>
          <Field label="Work arrangement">
            <select name="remotePreference" defaultValue={prefs?.remotePreference ?? ""} className={field}>
              <option value="">Not specified</option><option value="REMOTE">Remote</option><option value="HYBRID">Hybrid</option>
              <option value="ONSITE">On-site</option><option value="ANY">Any</option>
            </select>
          </Field>
          <Field label="Minimum salary" error={err["pref.salaryExpectation.min"]}>
            <input name="salaryMin" type="number" min={0} step={1000} defaultValue={prefs?.salaryExpectation?.min} className={field} />
          </Field>
          <Field label="Currency (3 letters)" error={err["pref.salaryExpectation.currency"]}>
            <input name="salaryCurrency" maxLength={3} defaultValue={prefs?.salaryExpectation?.currency ?? "USD"} className={field} />
          </Field>
          <Field label="Notice period (days)" error={err["pref.noticePeriodDays"]}>
            <input name="noticePeriodDays" type="number" min={0} defaultValue={prefs?.noticePeriodDays} className={field} />
          </Field>
          <Field label="Earliest start date">
            <input name="earliestStartDate" type="date" defaultValue={prefs?.earliestStartDate} className={field} />
          </Field>
        </div>
      </fieldset>

      <fieldset className={box}>
        <legend className={legend}>Voluntary self-identification (EEO)</legend>
        {p?.eeoUnreadable ? (
          <p role="alert" className="text-sm text-amber-700 dark:text-amber-400">
            Your saved EEO answers couldn&apos;t be read with the current encryption key, so they are shown as declined. Re-enter
            them and save to store them again. Old answers can only be recovered with the key that encrypted them.
          </p>
        ) : null}
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          Optional. By default every EEO question is answered “Decline to self-identify”. Answers below are used only
          if you tick the box, and unticking it resets them all to decline.
        </p>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="eeoConsent" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
          I consent to ApplyOS entering these answers on my behalf when an application asks.
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Gender">
            <select name="eeoGender" disabled={!consent} defaultValue={eeo?.gender === "DECLINE" ? "" : eeo?.gender} className={field}>
              <option value="">Decline to self-identify</option><option>Male</option><option>Female</option><option>Non-binary</option>
            </select>
          </Field>
          <Field label="Hispanic or Latino">
            <select name="eeoHispanic" disabled={!consent} defaultValue={eeo?.hispanicLatino === "DECLINE" ? "" : tri(eeo?.hispanicLatino as boolean)} className={field}>
              <option value="">Decline to self-identify</option><option value="yes">Yes</option><option value="no">No</option>
            </select>
          </Field>
          <Field label="Veteran status">
            <select name="eeoVeteran" disabled={!consent} defaultValue={eeo?.veteranStatus === "DECLINE" ? "" : eeo?.veteranStatus} className={field}>
              <option value="">Decline to self-identify</option>
              <option>I am a protected veteran</option><option>I am not a protected veteran</option>
            </select>
          </Field>
          <Field label="Disability status">
            <select name="eeoDisability" disabled={!consent} defaultValue={eeo?.disabilityStatus === "DECLINE" ? "" : eeo?.disabilityStatus} className={field}>
              <option value="">Decline to self-identify</option>
              <option>Yes, I have a disability</option><option>No, I do not have a disability</option>
            </select>
          </Field>
        </div>
        <div className="flex flex-col gap-1 text-sm">
          <span>Race / ethnicity</span>
          {RACES.map((r) => (
            <label key={r} className="flex items-center gap-2">
              <input type="checkbox" name="eeoRace" value={r} disabled={!consent} defaultChecked={eeoRace.includes(r)} />
              {r}
            </label>
          ))}
        </div>
      </fieldset>

      <div className="flex items-center gap-4">
        <button
          type="submit"
          disabled={pending}
          className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-60 dark:bg-zinc-50 dark:text-black"
        >
          {pending ? "Saving…" : "Save profile"}
        </button>
        {state.ok ? <span role="status" className="text-sm text-green-700">Saved.</span> : null}
        {state.error ? <span role="alert" className="text-sm text-red-600">{state.error}</span> : null}
      </div>
    </form>
  );
}
