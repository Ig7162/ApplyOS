"use client";

import { saveOnChange, submitKeeping } from "@/components/ui/settings-form";
import { useActionState } from "react";
import { runHeldNowAction, saveOvernightAction, type OvernightFormState } from "@/app/profile/overnight-actions";
import { Button } from "@/components/ui/button";
import { Explain, FeatureCard } from "@/components/ui/feature-card";
import { fieldClass } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import { formatClock, summaryText, type NightCounts, type OvernightSettings } from "@/domain/overnight";

interface Props {
  settings: OvernightSettings;
  /** Queued for tonight and not started. */
  held: number;
  lastNight: (NightCounts & { night: string }) | null;
  /** From the server, so the server and browser render the same list. */
  timeZones: string[];
}

const label = "flex flex-col gap-1 text-sm";

export function OvernightForm({ settings, held, lastNight, timeZones }: Props) {
  const [state, action, pending] = useActionState<OvernightFormState, FormData>(saveOvernightAction, {});
  const [now, runNow, starting] = useActionState<OvernightFormState, FormData>(runHeldNowAction, {});
  const zones = timeZones.includes(settings.timeZone) ? timeZones : [settings.timeZone, ...timeZones];
  return (
    <FeatureCard
      collapsible
      level={3}
      title="Overnight batch mode"
      status={`${settings.enabled ? `On, ${formatClock(settings.startMinute)}–${formatClock(settings.endMinute)}` : "Off"}${held > 0 ? ` · ${held} queued for tonight` : ""}`}
    >
      <p className="max-w-[65ch] text-sm text-muted">Fills queued jobs while you sleep so you can review them in the morning.</p>
      <Explain>
        <p>It saves each filled form instead of waiting for you, and gives you a summary when the window ends.</p>
        <p>
          It stops at review unless automatic submission is on, and then only for applications that pass its checks. It never
          solves CAPTCHAs or signs in for you; those wait for you. Your daily run limit still applies. During the window the
          only phone notifications are for confirmed automatic submissions.
        </p>
        <p>Turning this off leaves anything queued for tonight waiting until you turn it on again or run it now.</p>
      </Explain>
      <form action={action} onSubmit={submitKeeping(action)} className="flex flex-col gap-3">
        <Switch name="enabled" label="Overnight batch mode" defaultChecked={settings.enabled} onChange={saveOnChange()} />
        <div className="flex flex-wrap gap-3">
          <label className={label}>
            Start
            <input type="time" name="start" defaultValue={formatClock(settings.startMinute)} required className={`${fieldClass} !w-36`} />
          </label>
          <label className={label}>
            End
            <input type="time" name="end" defaultValue={formatClock(settings.endMinute)} required className={`${fieldClass} !w-36`} />
          </label>
          <label className={label}>
            Time zone
            <select name="timeZone" defaultValue={settings.timeZone} className={fieldClass}>
              {zones.map((z) => <option key={z} value={z}>{z}</option>)}
            </select>
          </label>
        </div>
        <div className="flex flex-wrap gap-3">
          <label className={label}>
            Most applications per night
            <input type="number" name="maxPerNight" min={1} max={50} defaultValue={settings.maxPerNight} required className={`${fieldClass} !w-28`} />
          </label>
          <label className={label}>
            At the same time
            <input type="number" name="parallel" min={1} max={20} defaultValue={settings.parallel} required className={`${fieldClass} !w-28`} />
            <span className="text-xs text-muted">Never more than the server allows.</span>
          </label>
        </div>
        <label className={label}>
          What to apply to
          <select name="source" defaultValue={settings.source} className={fieldClass}>
            <option value="queued">Only what I queued for tonight</option>
            <option value="queued_and_matches">What I queued, plus top new job matches</option>
          </select>
        </label>
        <label className={label}>
          Lowest fit score for a new match (0 to 100)
          <input type="number" name="fitThreshold" min={0} max={100} defaultValue={settings.fitThreshold} required className={`${fieldClass} !w-28`} />
        </label>
        <Button type="submit" disabled={pending} className="self-start">Save times and limits</Button>
        {state.error ? <p role="alert" className="text-sm text-danger-ink">{state.error}</p> : null}
        {state.ok ? <p role="status" className="text-sm text-link">Saved.</p> : null}
      </form>
      {held > 0 ? (
        <form action={runNow} className="flex flex-wrap items-center gap-3 text-sm">
          <span>{held === 1 ? "1 application is" : `${held} applications are`} queued for tonight.</span>
          <Button type="submit" disabled={starting}>Run now instead</Button>
        </form>
      ) : null}
      {now.started !== undefined ? <p role="status" className="text-sm text-link">Started {now.started}.</p> : null}
      <p className="text-sm">
        {lastNight ? `Night of ${lastNight.night}. ${summaryText(lastNight)}.` : "No overnight summary yet."}
      </p>
    </FeatureCard>
  );
}
