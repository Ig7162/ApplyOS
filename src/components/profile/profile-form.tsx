"use client";

import { useActionState, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { saveProfileAction, type ProfileFormState } from "@/app/profile/actions";
import { Button } from "@/components/ui/button";
import { cardClass } from "@/components/ui/card";
import { fieldClass as field } from "@/components/ui/field";
import { submitKeeping } from "@/components/ui/settings-form";
import { TabSection, useTabs } from "@/components/ui/tabs";
import type { EditableProfile } from "@/db/profiles";
import { COUNTRIES } from "@/domain/countries";
import { REGIONS } from "@/domain/regions";
import { groupOfError, unsetByGroup, type AnswerGroupId, type CountedField } from "./answer-fields";
import { AnswerGroup, useAnswerGroups } from "./answer-groups";
import { errorTab } from "./profile-tabs";

const legend = "float-left w-full text-base font-semibold [&+*]:clear-left";
const box = `flex flex-col gap-3 ${cardClass}`;
const link = "inline-flex min-h-11 items-center self-start text-sm font-medium text-link underline";
const remove = "inline-flex min-h-11 items-center self-start text-sm font-medium text-danger-ink hover:underline";
const tick = "flex min-h-11 items-center gap-2.5 text-sm";
/** One answer: the question on the left, its control on the right; stacked on a phone. */
const row = "flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4";
const control = "sm:w-60 sm:shrink-0";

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
      {error ? <span role="alert" className="text-danger-ink">{error}</span> : null}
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

const tri = (v: boolean | null | undefined) => (v === undefined || v === null ? "" : v ? "yes" : "no");

interface Question {
  name: string;
  group: AnswerGroupId;
  label: string;
  hint?: ReactNode;
  error?: string;
  node: (labelId: string) => ReactNode;
}

function Question({ q, unset, stopped }: { q: Question; unset: boolean; stopped: number }) {
  const labelId = `q-${q.name}`;
  return (
    <div className={row}>
      <div className="min-w-0 sm:pt-2.5">
        <p id={labelId} className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm">
          {q.label}
          {unset ? <span className="rounded-full border border-warn-solid/40 px-2 text-[0.6875rem] font-medium leading-5 text-warn-ink">Not set</span> : null}
        </p>
        {stopped > 0 ? <p className="mt-0.5 text-xs text-muted">Stopped {stopped} {stopped === 1 ? "application" : "applications"} in the last 30 days.</p> : null}
        {q.hint ? <p className="mt-0.5 text-xs text-muted">{q.hint}</p> : null}
        {q.error ? <p role="alert" className="mt-0.5 text-sm text-danger-ink">{q.error}</p> : null}
      </div>
      <div className={control}>{q.node(labelId)}</div>
    </div>
  );
}

/** Yes / No / Not set as three radios, so it posts exactly what the old select did ("yes", "no" or ""). */
function YesNo({ name, value, labelId }: { name: string; value: boolean | null | undefined; labelId: string }) {
  const chosen = tri(value);
  return (
    <div role="radiogroup" aria-labelledby={labelId} className="flex gap-1.5">
      {[["yes", "Yes"], ["no", "No"], ["", "Not set"]].map(([v, text]) => (
        // An answer is marked in the action colour; "Not set" only in grey, so it never looks like one.
        <label key={v} className={`flex min-h-11 flex-1 cursor-pointer items-center justify-center whitespace-nowrap rounded-lg border border-line-strong px-2 text-[0.8125rem] text-muted has-checked:bg-inset has-checked:text-ink has-focus-visible:outline-2 has-focus-visible:outline-accent ${v ? "has-checked:border-accent has-checked:font-semibold" : ""}`}>
          <input type="radio" name={name} value={v} defaultChecked={chosen === v} className="sr-only" />
          {text}
        </label>
      ))}
    </div>
  );
}

/** What the form would post right now, to tell whether anything differs from what is saved. */
const snapshot = (form: HTMLFormElement) => JSON.stringify([...new FormData(form).entries()].filter(([k]) => !k.startsWith("$")));

export function ProfileForm({ defaults, unset: unsetList, stopped }: {
  defaults: Defaults;
  /** Common questions with no saved answer: listed first and marked "Not set". */
  unset: readonly CountedField[];
  /** Field name to the number of applications that stopped on it, where that is known. */
  stopped: Readonly<Record<string, number>>;
}) {
  const [state, action, pending] = useActionState<ProfileFormState, FormData>(saveProfileAction, {});
  const p = defaults.profile;
  // Pinned at first render: a form left open across a /setup change must not overwrite it.
  const [setupVersion] = useState(p?.setupVersion ?? 0);
  const basics = p?.resumeData.basics;
  const prefs = p?.preferences;
  const eeo = p?.eeoDefaults;
  const common = p?.commonAnswers;
  const err = state.fieldErrors ?? {};
  const [consent, setConsent] = useState(Boolean(eeo?.consentedAt));
  const { active, select } = useTabs();
  const { selectGroup } = useAnswerGroups();
  const unset: ReadonlySet<string> = new Set(unsetList);
  const form = useRef<HTMLFormElement>(null);
  const saved = useRef<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const check = () => {
    if (form.current && saved.current !== null) setDirty(snapshot(form.current) !== saved.current);
  };

  // A rejected save shows the first tab with a problem, unless the one on screen already has one.
  useEffect(() => {
    const tabs: string[] = Object.keys(state.fieldErrors ?? {}).map(errorTab);
    if (tabs.length > 0 && !tabs.includes(active)) select(tabs[0]);
    const group = Object.keys(state.fieldErrors ?? {}).map(groupOfError).find((g) => g !== null);
    if (group) selectGroup(group);
    // Only when a new result arrives, not on every tab change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  const links = useRows(basics?.links ?? [], { label: "", url: "" });
  const work = useRows(p?.resumeData.work ?? [], {
    company: "", title: "", location: undefined, startDate: "", endDate: null, highlights: [] as string[],
  });
  const edu = useRows(p?.resumeData.education ?? [], { institution: "" } as NonNullable<typeof p>["resumeData"]["education"][number]);

  // Rows added or removed, and the self-identification consent, change what would be posted without a field event.
  useEffect(() => {
    if (saved.current === null && form.current) saved.current = snapshot(form.current);
    check();
  }, [links.rows, work.rows, edu.rows, consent]);

  // After a save, what is on screen is what is stored.
  useEffect(() => {
    if (!state.ok || !form.current) return;
    saved.current = snapshot(form.current);
    setDirty(false);
  }, [state]);

  const skillsText = (p?.resumeData.skills ?? [])
    .map((s) => (s.keywords.length ? `${s.name}: ${s.keywords.join(", ")}` : s.name))
    .join("\n");
  const eeoRace = Array.isArray(eeo?.raceEthnicity) ? eeo.raceEthnicity : [];

  const questions: Question[] = [
    { name: "authorizedToWorkUS", group: "eligibility", label: "Legally authorized to work in the US?", error: err["common.authorizedToWorkUS"], node: (id) => <YesNo name="authorizedToWorkUS" labelId={id} value={common?.authorizedToWorkUS} /> },
    { name: "needsSponsorshipNow", group: "eligibility", label: "Need immigration sponsorship now?", error: err["common.needsSponsorshipNow"], node: (id) => <YesNo name="needsSponsorshipNow" labelId={id} value={common?.needsSponsorshipNow} /> },
    { name: "needsSponsorshipFuture", group: "eligibility", label: "Will need sponsorship in the future?", error: err["common.needsSponsorshipFuture"], node: (id) => <YesNo name="needsSponsorshipFuture" labelId={id} value={common?.needsSponsorshipFuture} /> },
    { name: "usCitizen", group: "eligibility", label: "US citizen?", error: err["common.usCitizen"], node: (id) => <YesNo name="usCitizen" labelId={id} value={common?.usCitizen} /> },
    { name: "citizenshipCountries", group: "eligibility", label: "Countries of citizenship", hint: "Up to three.", error: err["common.citizenshipCountries"], node: () => (
      <div className="flex flex-col gap-1.5">
        {[0, 1, 2].map((i) => (
          <select key={i} name="citizenshipCountries" aria-label={`Country of citizenship ${i + 1}`} defaultValue={common?.citizenshipCountries?.[i] ?? ""} className={field}>
            <option value="">{i === 0 ? "Not set" : "None"}</option>
            {COUNTRIES.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        ))}
      </div>
    ) },
    { name: "is18OrOlder", group: "eligibility", label: "18 or older?", error: err["common.is18OrOlder"], node: (id) => <YesNo name="is18OrOlder" labelId={id} value={common?.is18OrOlder} /> },
    { name: "residencyAfterCitizenship", group: "eligibility", label: "Since your most recent citizenship, become a permanent resident elsewhere?", error: err["common.residencyAfterCitizenship"], node: (id) => <YesNo name="residencyAfterCitizenship" labelId={id} value={common?.residencyAfterCitizenship} /> },
    { name: "heldH1B", group: "eligibility", label: "Ever held H-1B status or had a petition approved?", error: err["common.heldH1B"], node: (id) => <YesNo name="heldH1B" labelId={id} value={common?.heldH1B} /> },
    { name: "workAuthorization", group: "eligibility", label: "Work authorization, in your words", error: err["pref.workAuthorization"], node: (id) => <input name="workAuthorization" aria-labelledby={id} defaultValue={prefs?.workAuthorization} className={field} /> },
    { name: "requiresSponsorship", group: "eligibility", label: "Requires sponsorship", hint: "Used to judge how well a job fits.", error: err["pref.requiresSponsorship"], node: (id) => <YesNo name="requiresSponsorship" labelId={id} value={prefs?.requiresSponsorship} /> },
    { name: "previouslyEmployedAtEmployer", group: "screening", label: "Worked before at the company you are applying to?", error: err["common.previouslyEmployedAtEmployer"], node: (id) => <YesNo name="previouslyEmployedAtEmployer" labelId={id} value={common?.previouslyEmployedAtEmployer} /> },
    { name: "nonCompete", group: "screening", label: "Bound by a non-compete or similar agreement?", error: err["common.nonCompete"], node: (id) => <YesNo name="nonCompete" labelId={id} value={common?.nonCompete} /> },
    { name: "referralSource", group: "screening", label: "How you usually hear about jobs", error: err["common.referralSource"], node: (id) => (
      <select name="referralSource" aria-labelledby={id} defaultValue={common?.referralSource ?? ""} className={field}>
        <option value="">Not set</option><option value="LinkedIn">LinkedIn</option><option value="Job board">Job board</option><option value="Company website">Company website</option><option value="Other">Other</option>
      </select>
    ) },
    { name: "languages", group: "screening", label: "Languages you speak", error: err["common.languages"], node: (id) => <input name="languages" aria-labelledby={id} defaultValue={common?.languages?.join(", ") ?? ""} placeholder="English, Spanish" className={field} /> },
    { name: "futureOpportunities", group: "screening", label: "Should companies consider you for future openings?", error: err["common.futureOpportunities"], node: (id) => <YesNo name="futureOpportunities" labelId={id} value={common?.futureOpportunities} /> },
    { name: "noOutsideApplications", group: "screening", label: "I only apply through ApplyOS", hint: "Lets it answer \u201chave you applied before?\u201d.", node: (id) => (
      <label className={tick}><input type="checkbox" name="noOutsideApplications" aria-labelledby={id} defaultChecked={common?.noOutsideApplications ?? false} /> Yes</label>
    ) },
    { name: "pronouns", group: "screening", label: "Pronouns", error: err["common.pronouns"], node: (id) => <input name="pronouns" aria-labelledby={id} maxLength={40} defaultValue={common?.pronouns ?? ""} placeholder="e.g. they/them" className={field} /> },
    { name: "preferredCodingLanguage", group: "screening", label: "Preferred coding language", error: err["common.preferredCodingLanguage"], node: (id) => <input name="preferredCodingLanguage" aria-labelledby={id} maxLength={40} defaultValue={common?.preferredCodingLanguage ?? ""} placeholder="e.g. Python" className={field} /> },
    { name: "aiToolsUsage", group: "screening", label: "How often you use AI tools", hint: "Picks the closest choice on multiple-choice questions.", error: err["common.aiToolsUsage"], node: (id) => (
      <select name="aiToolsUsage" aria-labelledby={id} defaultValue={common?.aiToolsUsage ?? ""} className={field}>
        <option value="">Not set</option><option value="none">I don’t use them</option><option value="occasionally">Occasionally</option><option value="regularly">Regularly (weekly)</option><option value="daily">Daily</option><option value="builds">I build or automate things with AI</option>
      </select>
    ) },
    { name: "governmentOfficial", group: "screening", label: "Are you a government official?", hint: "Now or in the past 5 years. Also answers \u201cever\u201d wordings, so leave Not set if you were one longer ago.", error: err["common.governmentOfficial"], node: (id) => <YesNo name="governmentOfficial" labelId={id} value={common?.governmentOfficial} /> },
    { name: "relativeOfGovernmentOfficial", group: "screening", label: "Is a close relative a government official?", hint: "For example a parent, child, sibling or partner.", error: err["common.relativeOfGovernmentOfficial"], node: (id) => <YesNo name="relativeOfGovernmentOfficial" labelId={id} value={common?.relativeOfGovernmentOfficial} /> },
    { name: "conflictOfInterest", group: "screening", label: "Any conflict of interest?", hint: "You or a close relative have a role or financial interest in the employer\u2019s competitor, customer or vendor. One answer for every employer.", error: err["common.conflictOfInterest"], node: (id) => <YesNo name="conflictOfInterest" labelId={id} value={common?.conflictOfInterest} /> },
    { name: "referredBySeniorLeader", group: "screening", label: "Referred by a senior leader?", hint: "A senior leader or decision-maker referred you. One answer for every employer.", error: err["common.referredBySeniorLeader"], node: (id) => <YesNo name="referredBySeniorLeader" labelId={id} value={common?.referredBySeniorLeader} /> },
    { name: "residenceState", group: "location", label: "State or province you live in", error: err["common.residenceState"], node: (id) => (
      <>
        <input name="residenceState" aria-labelledby={id} list="region-options" defaultValue={common?.residenceState ?? ""} placeholder="e.g. North Carolina" className={field} />
        <datalist id="region-options">
          {REGIONS.map((r) => <option key={r.code} value={r.name} />)}
        </datalist>
      </>
    ) },
    { name: "inOfficeOk", group: "location", label: "Willing to work in the office?", error: err["common.inOfficeOk"], node: (id) => (
      <select name="inOfficeOk" aria-labelledby={id} defaultValue={common?.inOfficeOk ?? ""} className={field}>
        <option value="">Not set</option><option value="remote_only">Remote only</option><option value="hybrid_ok">Hybrid (a few days a week) OK</option><option value="onsite_ok">Fully onsite OK</option>
      </select>
    ) },
    { name: "willingToRelocate", group: "location", label: "Willing to relocate?", error: err["pref.willingToRelocate"], node: (id) => <YesNo name="willingToRelocate" labelId={id} value={prefs?.willingToRelocate} /> },
    { name: "remotePreference", group: "location", label: "Work arrangement you want", error: err["pref.remotePreference"], node: (id) => (
      <select name="remotePreference" aria-labelledby={id} defaultValue={prefs?.remotePreference ?? ""} className={field}>
        <option value="">Not set</option><option value="REMOTE">Remote</option><option value="HYBRID">Hybrid</option><option value="ONSITE">On-site</option><option value="ANY">Any</option>
      </select>
    ) },
    { name: "locationPreferences", group: "location", label: "Office locations, best first", hint: "Up to 5, comma-separated city names or Remote.", error: err["common.locationPreferences"], node: (id) => <input name="locationPreferences" aria-labelledby={id} defaultValue={common?.locationPreferences?.join(", ") ?? ""} placeholder="New York, Remote, Raleigh" className={field} /> },
    { name: "openToAnyLocation", group: "location", label: "Open to any location", hint: "Fills the remaining location choices.", node: (id) => (
      <label className={tick}><input type="checkbox" name="openToAnyLocation" aria-labelledby={id} defaultChecked={common?.openToAnyLocation ?? false} /> Yes</label>
    ) },
    { name: "earliestStartDate", group: "preferences", label: "Earliest start date", error: err["pref.earliestStartDate"], node: (id) => <input name="earliestStartDate" aria-labelledby={id} type="date" defaultValue={prefs?.earliestStartDate} className={field} /> },
    { name: "salaryMin", group: "preferences", label: "Minimum salary", error: err["pref.salaryExpectation.min"], node: (id) => <input name="salaryMin" aria-labelledby={id} type="number" min={0} step={1000} defaultValue={prefs?.salaryExpectation?.min} className={field} /> },
    { name: "salaryCurrency", group: "preferences", label: "Salary currency", hint: "3 letters.", error: err["pref.salaryExpectation.currency"], node: (id) => <input name="salaryCurrency" aria-labelledby={id} maxLength={3} defaultValue={prefs?.salaryExpectation?.currency ?? "USD"} className={field} /> },
    { name: "noticePeriodDays", group: "preferences", label: "Notice period (days)", error: err["pref.noticePeriodDays"], node: (id) => <input name="noticePeriodDays" aria-labelledby={id} type="number" min={0} defaultValue={prefs?.noticePeriodDays} className={field} /> },
    { name: "offerDeadline", group: "preferences", label: "Do you have an offer or recruiting deadline?", error: err["common.offerDeadline"], node: (id) => (
      <div className="flex flex-col gap-1.5">
        <select name="offerDeadline" aria-labelledby={id} defaultValue={tri(common?.offerDeadline?.hasDeadline)} className={field}>
          <option value="">Not set</option>
          <option value="no">No</option>
          <option value="yes">Yes</option>
        </select>
        <label className="flex flex-col gap-1 text-xs text-muted">
          Deadline date (if yes)
          <input name="offerDeadlineDate" type="date" defaultValue={common?.offerDeadline?.date ?? ""} className={field} />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted">
          Context (if yes, up to 200 characters)
          <input name="offerDeadlineNote" maxLength={200} defaultValue={common?.offerDeadline?.note ?? ""} className={field} />
        </label>
      </div>
    ) },
    { name: "engineeringInterests", group: "preferences", label: "Engineering interests, best first", hint: "Up to 6, comma-separated.", error: err["common.engineeringInterests"], node: (id) => <input name="engineeringInterests" aria-labelledby={id} defaultValue={common?.engineeringInterests?.join(", ") ?? ""} placeholder="Full-stack, Backend" className={field} /> },
  ];
  // Unanswered common questions first; the order is otherwise fixed.
  const sorted = [...questions].sort((a, b) => Number(unset.has(b.name)) - Number(unset.has(a.name)));
  const unsetCounts = unsetByGroup(new Set(unsetList));
  const groupNote = (group: AnswerGroupId) => {
    const n = unsetCounts[group] ?? 0;
    return n > 0 ? `${n} not set. ApplyOS hands these to you during a run.` : "Anything left as “Not set” is handed to you during a run.";
  };

  return (
    <form
      ref={form}
      action={action}
      onSubmit={submitKeeping(action)}
      onChange={check}
      onInvalidCapture={(e: FormEvent) => {
        const folded = (e.target as Element).closest("details");
        if (folded) folded.open = true;
      }}
      className="flex flex-col gap-6"
    >
      <input type="hidden" name="setupVersion" value={setupVersion} />
      <TabSection tab="basics" className="flex flex-col gap-6">
      <fieldset id="profile-basics" className={box}>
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
        <p className="text-[0.8125rem] text-muted">
          Street address and county are saved on <Link href="/setup?g=where-you-live" className="text-link underline">Setup, Where you live</Link>.
        </p>
        <Field label="Summary">
          <textarea name="summary" rows={3} defaultValue={basics?.summary} className={field} />
        </Field>
        <div className="flex flex-col gap-2">
          <span className="text-sm">Links</span>
          {links.rows.map((r, i) => (
            <div key={r.id} className="flex gap-2">
              <input name={`link.${r.id}.label`} placeholder="GitHub" defaultValue={r.value.label} aria-label={`Link ${i + 1} label`} className={field} />
              <input name={`link.${r.id}.url`} placeholder="https://…" defaultValue={r.value.url} aria-label={`Link ${i + 1} URL`} className={field} />
              <button type="button" onClick={() => links.remove(r.id)} className={remove}>Remove</button>
            </div>
          ))}
          {Object.keys(err).some((k) => k.startsWith("basics.links")) ? (
            <span role="alert" className="text-sm text-danger-ink">Each link needs a full https:// URL.</span>
          ) : null}
          <button type="button" onClick={links.add} className={link}>Add link</button>
        </div>
      </fieldset>
      </TabSection>

      <TabSection tab="experience" className="flex flex-col gap-6">
      <fieldset className={box}>
        <legend className={legend}>Work experience</legend>
        <div className="divide-y divide-line">
        {work.rows.map((r) => (
          <details key={r.id} open={!r.value.company && !r.value.title} className="group">
            <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 py-1 text-sm [&::-webkit-details-marker]:hidden">
              <span aria-hidden className="text-muted transition-transform group-open:rotate-90 motion-reduce:transition-none">▸</span>
              <span className="min-w-0 flex-1 break-words">
                <span className="font-medium">{[r.value.title, r.value.company].filter(Boolean).join(", ") || "New position"}</span>
                {r.value.startDate ? <span className="text-muted"> · {r.value.startDate} to {r.value.endDate ?? "now"}</span> : null}
              </span>
            </summary>
          <div className="flex flex-col gap-2 pb-3">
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
            <button type="button" onClick={() => work.remove(r.id)} className={remove}>Remove position</button>
          </div>
          </details>
        ))}
        </div>
        <button type="button" onClick={work.add} className={link}>Add position</button>
      </fieldset>

      <fieldset id="profile-education" className={box}>
        <legend className={legend}>Education</legend>
        <div className="divide-y divide-line">
        {edu.rows.map((r, i) => (
          <details key={r.id} open={!r.value.institution} className="group">
            <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 py-1 text-sm [&::-webkit-details-marker]:hidden">
              <span aria-hidden className="text-muted transition-transform group-open:rotate-90 motion-reduce:transition-none">▸</span>
              <span className="min-w-0 flex-1 break-words">
                <span className="font-medium">{r.value.institution || "New school"}</span>
                {r.value.degree || r.value.field ? <span className="text-muted"> · {[r.value.degree, r.value.field].filter(Boolean).join(", ")}</span> : null}
              </span>
            </summary>
          <div className="flex flex-col gap-2 pb-3">
            <div className="grid gap-2 sm:grid-cols-2">
              <Field label="Institution"><input name={`edu.${r.id}.institution`} defaultValue={r.value.institution} className={field} /></Field>
              <Field label="Degree"><input name={`edu.${r.id}.degree`} defaultValue={r.value.degree} className={field} /></Field>
              <Field label="Field of study"><input name={`edu.${r.id}.field`} defaultValue={r.value.field} className={field} /></Field>
              <Field label="GPA (leave blank to answer yourself)" error={err[`education.${i}.gpa`]}><input name={`edu.${r.id}.gpa`} defaultValue={r.value.gpa} className={field} /></Field>
              <Field label="Start"><input name={`edu.${r.id}.startDate`} type="month" defaultValue={r.value.startDate} className={field} /></Field>
              <Field label="End"><input name={`edu.${r.id}.endDate`} type="month" defaultValue={r.value.endDate} className={field} /></Field>
            </div>
            <button type="button" onClick={() => edu.remove(r.id)} className={remove}>Remove school</button>
          </div>
          </details>
        ))}
        </div>
        <button type="button" onClick={edu.add} className={link}>Add education</button>
      </fieldset>

      <fieldset className={box}>
        <legend className={legend}>Skills</legend>
        <Field label="One group per line, e.g. “Languages: TypeScript, Go”">
          <textarea name="skills" rows={4} defaultValue={skillsText} className={field} />
        </Field>
      </fieldset>
      </TabSection>

      <TabSection tab="answers">
        {(["eligibility", "screening", "location", "preferences"] as const).map((group) => (
          <AnswerGroup key={group} id={group} note={groupNote(group)}>
            {sorted.filter((q) => q.group === group).map((q) => (
              <Question key={q.name} q={q} unset={unset.has(q.name)} stopped={stopped[q.name] ?? 0} />
            ))}
          </AnswerGroup>
        ))}
        <AnswerGroup id="agreements" note="You are agreeing to these.">
          <div className="flex flex-col gap-3 p-4">
        <p className="text-sm text-muted">
          Off by default: these are left for you. Anything confirmed for you is listed on the review screen. Marketing
          opt-ins and background check consents are never accepted for you.
        </p>
        <label className={tick}>
          <input type="checkbox" name="autoAcknowledge" defaultChecked={common?.autoAcknowledge ?? false} />
          Automatically confirm standard notices: privacy notices, “I confirm receipt”, data-processing consent,
          AI-in-hiring notices, “I certify the information is accurate”.
        </label>
        <label className={tick}>
          <input type="checkbox" name="autoAcceptArbitration" defaultChecked={common?.autoAcceptArbitration ?? false} />
          Automatically accept arbitration agreements
        </label>
        <p className="text-sm text-warn-ink">
          Arbitration agreements usually waive your right to sue in court or join a class action.
        </p>
        <Field label="Your name, as you sign it" error={err["common.eSignatureName"]}>
          <input name="eSignatureName" maxLength={120} defaultValue={common?.eSignatureName ?? ""} className={field} />
        </Field>
        <label className={tick}>
          <input type="checkbox" name="autoESign" defaultChecked={common?.autoESign ?? false} />
          Sign with this name (and today’s date) in typed signature fields, including the voluntary disability form once your saved answer is filled in
        </label>
          </div>
        </AnswerGroup>
        <AnswerGroup id="eeo" note="Voluntary self-identification (EEO).">
          <div className="flex flex-col gap-3 p-4">
        {p?.eeoUnreadable ? (
          <p role="alert" className="text-sm text-warn-ink">
            Your saved EEO answers couldn&apos;t be read with the current encryption key, so they are shown as declined. Re-enter
            them and save to store them again. Old answers can only be recovered with the key that encrypted them.
          </p>
        ) : null}
        <p className="text-sm text-muted">
          Optional. By default every EEO question is answered “Decline to self-identify”. Answers below are used only
          if you tick the box, and unticking it resets them all to decline.
        </p>
        <label className={tick}>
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
            <label key={r} className={tick}>
              <input type="checkbox" name="eeoRace" value={r} disabled={!consent} defaultChecked={eeoRace.includes(r)} />
              {r}
            </label>
          ))}
        </div>
          </div>
        </AnswerGroup>
      </TabSection>

      {/* Only when there is something to save; the whole profile is saved at once. */}
      <div
        hidden={!dirty && p !== null && !state.error && !pending}
        className="sticky bottom-3 z-10 flex flex-wrap items-center gap-3 rounded-xl border border-line-strong bg-card p-3 shadow-lg max-md:bottom-[calc(4rem+env(safe-area-inset-bottom))]"
      >
        <span className="mr-auto text-sm font-medium">{p === null ? "Nothing is saved yet" : "Unsaved changes"}</span>
        {state.error ? <span role="alert" className="text-sm text-danger-ink">{state.error}</span> : null}
        <Button type="submit" variant="primary" disabled={pending} className="max-sm:w-full">{pending ? "Saving…" : "Save profile"}</Button>
      </div>
      {state.ok && !dirty ? <p role="status" className="text-sm text-success-ink">Saved.</p> : null}
    </form>
  );
}
