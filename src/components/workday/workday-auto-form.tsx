"use client";

import { useActionState } from "react";
import { saveWorkdayAutoCreateAction } from "@/app/profile/workday-actions";
import { saveOnChange, submitKeeping } from "@/components/ui/settings-form";
import { Switch } from "@/components/ui/switch";

const CONFIRM =
  "Create Workday accounts without asking? ApplyOS will make an account in your name at any Workday employer you apply to, including jobs it queued for you. Terms boxes still follow your permissions.";

export function WorkdayAutoForm({ enabled, since, ready }: { enabled: boolean; since: string | null; ready: boolean }) {
  const [state, action, pending] = useActionState<{ error?: string }, FormData>(saveWorkdayAutoCreateAction, {});
  return (
    <form action={action} onSubmit={submitKeeping(action)} className="flex flex-col gap-2">
      <Switch
        name="on"
        label="Create accounts without asking"
        description={enabled && since ? `On since ${since}. You still verify the email.` : "Off. ApplyOS asks before each new account."}
        defaultChecked={enabled}
        disabled={pending || (!ready && !enabled)}
        onChange={saveOnChange(CONFIRM)}
      />
      {state.error ? <p role="alert" className="text-sm text-danger-ink">{state.error}</p> : null}
    </form>
  );
}
