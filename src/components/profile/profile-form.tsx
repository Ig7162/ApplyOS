"use client";

import { useActionState, useEffect, useState } from "react";
import { saveProfileAction, type ProfileFormState } from "@/app/profile/actions";
import { Button } from "@/components/ui/button";
import { cardClass } from "@/components/ui/card";
import { fieldClass as field } from "@/components/ui/field";
import { TabSection, useTabs } from "@/components/ui/tabs";
import type { EditableProfile } from "@/db/profiles";
import { COUNTRIES } from "@/domain/countries";
import { REGIONS } from "@/domain/regions";
import { errorTab } from "./profile-tabs";

const legend = "float-left w-full font-heading text-lg font-semibold [&+*]:clear-left";
const box = `flex flex-col gap-3 ${cardClass}`;
const link = "inline-flex min-h-11 items-center self-start text-sm font-medium text-link underline";
const remove = "inline-flex min-h-11 items-center self-start text-sm font-medium text-danger-ink underline";
const row = "flex flex-col gap-2 rounded-xl border border-line p-3";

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

export function ProfileForm({ defaults }: { defaults: Defaults }) {
  const [state, action, pending] = useActionState<ProfileFormState, FormData>(saveProfileAction, {});
  const p = defaults.profile;
  const basics = p?.resumeData.basics;
  const prefs = p?.preferences;
  const eeo = p?.eeoDefaults;
  const common = p?.commonAnswers;
  const err = state.fieldErrors ?? {};
  const [consent, setConsent] = useState(Boolean(eeo?.consentedAt));
  const { active, select } = useTabs();

  // A rejected save shows the first tab with a problem, unless the one on screen already has one.
  useEffect(() => {
    const tabs: string[] = Object.keys(state.fieldErrors ?? {}).map(errorTab);
    if (tabs.length > 0 && !tabs.includes(active)) select(tabs[0]);
    // Only when a new result arrives, not on every tab change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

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
        {work.rows.map((r) => (
          <div key={r.id} className={row}>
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
            <button type="button" onClick={() => work.remove(r.id)} className={remove}>Remove</button>
          </div>
        ))}
        <button type="button" onClick={work.add} className={link}>Add position</button>
      </fieldset>

      <fieldset id="profile-education" className={box}>
        <legend className={legend}>Education</legend>
        {edu.rows.map((r, i) => (
          <div key={r.id} className={row}>
            <div className="grid gap-2 sm:grid-cols-2">
              <Field label="Institution"><input name={`edu.${r.id}.institution`} defaultValue={r.value.institution} className={field} /></Field>
              <Field label="Degree"><input name={`edu.${r.id}.degree`} defaultValue={r.value.degree} className={field} /></Field>
              <Field label="Field of study"><input name={`edu.${r.id}.field`} defaultValue={r.value.field} className={field} /></Field>
              <Field label="GPA (leave blank to answer yourself)" error={err[`education.${i}.gpa`]}><input name={`edu.${r.id}.gpa`} defaultValue={r.value.gpa} className={field} /></Field>
              <Field label="Start"><input name={`edu.${r.id}.startDate`} type="month" defaultValue={r.value.startDate} className={field} /></Field>
              <Field label="End"><input name={`edu.${r.id}.endDate`} type="month" defaultValue={r.value.endDate} className={field} /></Field>
            </div>
            <button type="button" onClick={() => edu.remove(r.id)} className={remove}>Remove</button>
          </div>
        ))}
        <button type="button" onClick={edu.add} className={link}>Add education</button>
      </fieldset>

      <fieldset className={box}>
        <legend className={legend}>Skills</legend>
        <Field label="One group per line, e.g. “Languages: TypeScript, Go”">
          <textarea name="skills" rows={4} defaultValue={skillsText} className={field} />
        </Field>
      </fieldset>
      </TabSection>

      <TabSection tab="answers" className="flex flex-col gap-6">
      <fieldset id="application-preferences" className={box}>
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

      <fieldset id="common-answers" className={box}>
        <legend className={legend}>Common application answers</legend>
        <p className="text-sm text-muted">
          Used to answer screening questions that nearly every application asks. Anything left as “Not set” is handed to you
          during the run. Not part of the EEO section.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Legally authorized to work in the US" error={err["common.authorizedToWorkUS"]}>
            <select name="authorizedToWorkUS" defaultValue={tri(common?.authorizedToWorkUS)} className={field}>
              <option value="">Not set</option><option value="yes">Yes</option><option value="no">No</option>
            </select>
          </Field>
          <Field label="Need immigration sponsorship now" error={err["common.needsSponsorshipNow"]}>
            <select name="needsSponsorshipNow" defaultValue={tri(common?.needsSponsorshipNow)} className={field}>
              <option value="">Not set</option><option value="yes">Yes</option><option value="no">No</option>
            </select>
          </Field>
          <Field label="Will need sponsorship in the future" error={err["common.needsSponsorshipFuture"]}>
            <select name="needsSponsorshipFuture" defaultValue={tri(common?.needsSponsorshipFuture)} className={field}>
              <option value="">Not set</option><option value="yes">Yes</option><option value="no">No</option>
            </select>
          </Field>
          <Field label="State or province of residence" error={err["common.residenceState"]}>
            <input name="residenceState" list="region-options" defaultValue={common?.residenceState ?? ""} placeholder="e.g. North Carolina" className={field} />
            <datalist id="region-options">
              {REGIONS.map((r) => <option key={r.code} value={r.name} />)}
            </datalist>
          </Field>
          <Field label="How you usually hear about jobs" error={err["common.referralSource"]}>
            <select name="referralSource" defaultValue={common?.referralSource ?? ""} className={field}>
              <option value="">Not set</option><option value="LinkedIn">LinkedIn</option><option value="Job board">Job board</option>
              <option value="Company website">Company website</option><option value="Other">Other</option>
            </select>
          </Field>
          <Field label="Have you previously worked at the company you're applying to?" error={err["common.previouslyEmployedAtEmployer"]}>
            <select name="previouslyEmployedAtEmployer" defaultValue={tri(common?.previouslyEmployedAtEmployer)} className={field}>
              <option value="">Not set</option><option value="yes">Yes</option><option value="no">No</option>
            </select>
          </Field>
          <Field label="Willing to work in the office?" error={err["common.inOfficeOk"]}>
            <select name="inOfficeOk" defaultValue={common?.inOfficeOk ?? ""} className={field}>
              <option value="">Not set</option><option value="remote_only">Remote only</option>
              <option value="hybrid_ok">Hybrid (a few days a week) OK</option><option value="onsite_ok">Fully onsite OK</option>
            </select>
          </Field>
          <Field label="Are you 18 or older?" error={err["common.is18OrOlder"]}>
            <select name="is18OrOlder" defaultValue={tri(common?.is18OrOlder)} className={field}>
              <option value="">Not set</option><option value="yes">Yes</option><option value="no">No</option>
            </select>
          </Field>
          <Field label="Are you a US citizen?" error={err["common.usCitizen"]}>
            <select name="usCitizen" defaultValue={tri(common?.usCitizen)} className={field}>
              <option value="">Not set</option><option value="yes">Yes</option><option value="no">No</option>
            </select>
          </Field>
          {[0, 1, 2].map((i) => (
            <Field key={i} label={`Country of citizenship ${i + 1}`} error={i === 0 ? err["common.citizenshipCountries"] : undefined}>
              <select name="citizenshipCountries" defaultValue={common?.citizenshipCountries?.[i] ?? ""} className={field}>
                <option value="">Not set</option>
                {COUNTRIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </Field>
          ))}
          <Field label="Have you ever held H-1B status or had an H-1B petition approved?" error={err["common.heldH1B"]}>
            <select name="heldH1B" defaultValue={tri(common?.heldH1B)} className={field}>
              <option value="">Not set</option><option value="yes">Yes</option><option value="no">No</option>
            </select>
          </Field>
          <Field label="Are you bound by a non-compete or similar agreement?" error={err["common.nonCompete"]}>
            <select name="nonCompete" defaultValue={tri(common?.nonCompete)} className={field}>
              <option value="">Not set</option><option value="yes">Yes</option><option value="no">No</option>
            </select>
          </Field>
          <Field label="Should companies consider you for future openings?" error={err["common.futureOpportunities"]}>
            <select name="futureOpportunities" defaultValue={tri(common?.futureOpportunities)} className={field}>
              <option value="">Not set</option><option value="yes">Yes</option><option value="no">No</option>
            </select>
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="noOutsideApplications" defaultChecked={common?.noOutsideApplications ?? false} />
            I only apply through ApplyOS (lets it answer &quot;have you applied before?&quot;)
          </label>
          <Field label="Preferred coding language" error={err["common.preferredCodingLanguage"]}>
            <input name="preferredCodingLanguage" maxLength={40} defaultValue={common?.preferredCodingLanguage ?? ""} placeholder="e.g. Python" className={field} />
          </Field>
          <Field label="Pronouns" error={err["common.pronouns"]}>
            <input name="pronouns" maxLength={40} defaultValue={common?.pronouns ?? ""} placeholder="e.g. he/him" className={field} />
          </Field>
          <Field label="Office locations, best first (up to 5, comma-separated city names or Remote)" error={err["common.locationPreferences"]}>
            <input name="locationPreferences" defaultValue={common?.locationPreferences?.join(", ") ?? ""} placeholder="New York, Seattle, Remote, Raleigh" className={field} />
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="openToAnyLocation" defaultChecked={common?.openToAnyLocation ?? false} />
            Open to any location (fill remaining location choices)
          </label>
          <Field label="Engineering interests, best first (up to 6, comma-separated)" error={err["common.engineeringInterests"]}>
            <input name="engineeringInterests" defaultValue={common?.engineeringInterests?.join(", ") ?? ""} placeholder="Full-stack, Backend, Frontend, Infrastructure" className={field} />
          </Field>
          <Field label="Do you have an offer or recruiting deadline?" error={err["common.offerDeadline"]}>
            <select name="offerDeadline" defaultValue={tri(common?.offerDeadline?.hasDeadline)} className={field}>
              <option value="">Not set</option>
              <option value="no">No</option>
              <option value="yes">Yes</option>
            </select>
          </Field>
          <Field label="Deadline date (if yes)">
            <input name="offerDeadlineDate" type="date" defaultValue={common?.offerDeadline?.date ?? ""} className={field} />
          </Field>
          <Field label="Deadline context (if yes, up to 200 characters)">
            <input name="offerDeadlineNote" maxLength={200} defaultValue={common?.offerDeadline?.note ?? ""} className={field} />
          </Field>
          <Field label="Languages you speak (comma-separated, e.g. English, Spanish)" error={err["common.languages"]}>
            <input name="languages" defaultValue={common?.languages?.join(", ") ?? ""} className={field} />
          </Field>
        </div>
      </fieldset>

      <fieldset className={box}>
        <legend className={legend}>Compliance questions</legend>
        <p className="text-sm text-muted">
          These are statements you make to an employer, so only your own answer is used; AI never answers them. “Not set”
          hands the question to you.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Are you a government official?" error={err["common.governmentOfficial"]}>
            <select name="governmentOfficial" defaultValue={tri(common?.governmentOfficial)} className={field}>
              <option value="">Not set</option><option value="yes">Yes</option><option value="no">No</option>
            </select>
            <span className="text-muted">Now or in the past 5 years. Also answers “ever” wordings, so leave Not set if you were one longer ago.</span>
          </Field>
          <Field label="Is a close relative a government official?" error={err["common.relativeOfGovernmentOfficial"]}>
            <select name="relativeOfGovernmentOfficial" defaultValue={tri(common?.relativeOfGovernmentOfficial)} className={field}>
              <option value="">Not set</option><option value="yes">Yes</option><option value="no">No</option>
            </select>
            <span className="text-muted">For example a parent, child, sibling or partner.</span>
          </Field>
          <Field label="Any conflict of interest?" error={err["common.conflictOfInterest"]}>
            <select name="conflictOfInterest" defaultValue={tri(common?.conflictOfInterest)} className={field}>
              <option value="">Not set</option><option value="yes">Yes</option><option value="no">No</option>
            </select>
            <span className="text-muted">You or a close relative have a role or financial interest in the employer’s competitor, customer or vendor. One answer for every employer.</span>
          </Field>
          <Field label="Referred by a senior leader?" error={err["common.referredBySeniorLeader"]}>
            <select name="referredBySeniorLeader" defaultValue={tri(common?.referredBySeniorLeader)} className={field}>
              <option value="">Not set</option><option value="yes">Yes</option><option value="no">No</option>
            </select>
            <span className="text-muted">A senior leader or decision-maker referred you. One answer for every employer.</span>
          </Field>
          <Field label="How often you use AI tools" error={err["common.aiToolsUsage"]}>
            <select name="aiToolsUsage" defaultValue={common?.aiToolsUsage ?? ""} className={field}>
              <option value="">Not set</option><option value="none">I don’t use them</option><option value="occasionally">Occasionally</option>
              <option value="regularly">Regularly (weekly)</option><option value="daily">Daily</option><option value="builds">I build or automate things with AI</option>
            </select>
            <span className="text-muted">Picks the closest choice on multiple-choice questions.</span>
          </Field>
        </div>
      </fieldset>

      <fieldset className={box}>
        <legend className={legend}>Acknowledgments (you&apos;re agreeing to these)</legend>
        <p className="text-sm text-muted">
          Off by default: these are left for you. Anything confirmed for you is listed on the review screen. Marketing
          opt-ins and background check consents are never accepted for you.
        </p>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="autoAcknowledge" defaultChecked={common?.autoAcknowledge ?? false} />
          Automatically confirm standard notices: privacy notices, “I confirm receipt”, data-processing consent,
          AI-in-hiring notices, “I certify the information is accurate”.
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="autoAcceptArbitration" defaultChecked={common?.autoAcceptArbitration ?? false} />
          Automatically accept arbitration agreements
        </label>
        <p className="text-sm text-warn-ink">
          Arbitration agreements usually waive your right to sue in court or join a class action.
        </p>
        <Field label="Your name, as you sign it" error={err["common.eSignatureName"]}>
          <input name="eSignatureName" maxLength={120} defaultValue={common?.eSignatureName ?? ""} className={field} />
        </Field>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="autoESign" defaultChecked={common?.autoESign ?? false} />
          Sign with this name (and today’s date) in typed signature fields
        </label>
      </fieldset>

      <fieldset className={box}>
        <legend className={legend}>Voluntary self-identification (EEO)</legend>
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
      </TabSection>

      <div className="sticky bottom-3 z-10 flex flex-wrap items-center gap-4 rounded-2xl border border-line bg-card p-3 shadow-sm max-md:bottom-[calc(4rem+env(safe-area-inset-bottom))]">
        <Button type="submit" variant="primary" disabled={pending}>{pending ? "Saving…" : "Save profile"}</Button>
        {state.ok ? <span role="status" className="text-sm text-link">Saved.</span> : null}
        {state.error ? <span role="alert" className="text-sm text-danger-ink">{state.error}</span> : null}
      </div>
    </form>
  );
}
