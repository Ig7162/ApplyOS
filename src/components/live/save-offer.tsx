"use client";

import { saveToProfileAction } from "@/app/applications/[id]/live/save-profile-actions";

export const GAP_LABEL = "Not in your profile yet";

/** Unticked until the user ticks it: nothing is remembered without that. */
export function SaveOffer({ checked, onChange, gap, disabled = false }: { checked: boolean; onChange: (on: boolean) => void; gap: boolean; disabled?: boolean }) {
  return (
    <div className="flex flex-col gap-1">
      {gap ? <p className="text-sm text-warn-ink">{GAP_LABEL}</p> : null}
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" className="size-5" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
        Save this for next time?
      </label>
    </div>
  );
}

/** Saves a ticked answer, asking before it replaces one. Returns what to say when it was not saved. */
export async function saveToProfile(applicationId: string, label: string, values: string[]): Promise<string | null> {
  try {
    let result = await saveToProfileAction(applicationId, label, values, false);
    if (result.status === "replace") {
      if (!window.confirm(`Replace your saved ${result.name} (${result.current})?`)) return null;
      result = await saveToProfileAction(applicationId, label, values, true);
    }
    return result.status === "unsaved" ? result.error : null;
  } catch {
    return "Not saved to your profile. Try again from Setup.";
  }
}
