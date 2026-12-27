"use client";

import { useState } from "react";
import { setDemoModeAction } from "@/app/demo-actions";

/** Saves, then reloads the page: components that keep their own copy of data must not keep showing the old one. */
async function apply(patch: { on?: boolean; hideSchool?: boolean; hideEmployers?: boolean }) {
  const result = await setDemoModeAction(patch);
  if (result.ok) window.location.reload();
  return result.ok;
}

export function DemoToggle({ on, className }: { on: boolean; className?: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className={className}
      disabled={busy}
      aria-pressed={on}
      onClick={async () => {
        setBusy(true);
        if (!(await apply({ on: !on }))) setBusy(false);
      }}
    >
      {on ? "Turn demo mode off" : "Turn demo mode on"}
    </button>
  );
}

export function DemoOption({ name, label, checked }: { name: "hideSchool" | "hideEmployers"; label: string; checked: boolean }) {
  const [value, setValue] = useState(checked);
  return (
    <label className="flex min-h-11 items-center gap-2 text-sm">
      <input
        type="checkbox"
        checked={value}
        onChange={async (e) => {
          const next = e.target.checked;
          setValue(next);
          if (!(await apply({ [name]: next }))) setValue(!next);
        }}
      />
      {label}
    </label>
  );
}
