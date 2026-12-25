"use client";

import { useActionState, useRef } from "react";
import { setPermissionAction, type SetupFormState } from "@/app/setup/actions";
import { fieldClass } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import type { Permission } from "@/domain/permissions";

/** One permission, one form: flipping the switch saves it. */
export function PermissionSwitch({ permission, on, since, name, disabled }: { permission: Permission; on: boolean; since: string | null; name?: string; disabled: boolean }) {
  const [state, action, pending] = useActionState<SetupFormState, FormData>(setPermissionAction, {});
  const form = useRef<HTMLFormElement>(null);
  return (
    <li className="p-4 sm:p-5">
      <form ref={form} action={action} className="flex flex-col gap-2">
        <input type="hidden" name="key" value={permission.key} />
        {permission.key === "esign" ? (
          <label className="flex flex-col gap-1.5 text-[0.8125rem] font-medium">
            Your name, as you sign it
            <input name="name" maxLength={120} defaultValue={name ?? ""} disabled={disabled} autoComplete="name" className={fieldClass} />
          </label>
        ) : null}
        {/* Keyed by the saved state, so a refused change snaps back. */}
        <Switch
          key={`${on}-${state.error ?? ""}`}
          name="on"
          label={permission.title}
          description={permission.does}
          defaultChecked={on}
          disabled={disabled || pending}
          onChange={() => form.current?.requestSubmit()}
        />
        {permission.warning ? <p className="text-[0.8125rem] text-warn-ink">{permission.warning}</p> : null}
        {permission.submits ? <p className="text-[0.8125rem] text-muted">{permission.submits}</p> : null}
        <p role="status" className={`text-[0.8125rem] ${state.error ? "text-danger-ink" : "text-faint"}`}>
          {pending ? "Saving…" : state.error ?? (on ? (since ? `On since ${since}` : "On, set in your profile") : "Off")}
        </p>
        <noscript><button type="submit">Save</button></noscript>
      </form>
    </li>
  );
}
