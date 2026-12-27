"use client";

import { buttonClass } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { useActionState } from "react";
import { draftReferralAction, type NetworkActionState } from "@/app/network/actions";

const input = fieldClass;

export function DraftForm({ contactId, role, hasProfile }: { contactId: string; role: string; hasProfile: boolean }) {
  const [state, action, pending] = useActionState<NetworkActionState, FormData>(draftReferralAction, {});
  return (
    <form action={action} className="flex flex-col gap-1">
      <input type="hidden" name="contactId" value={contactId} />
      <div className="flex flex-wrap items-center gap-2">
        <input name="role" defaultValue={role} required maxLength={200} placeholder="Role title" aria-label="Role title" className={`${input} !w-auto`} />
        <select name="channel" defaultValue={hasProfile ? "LINKEDIN" : "EMAIL"} aria-label="Channel" className={`${input} !w-auto`}>
          <option value="LINKEDIN">LinkedIn note</option>
          <option value="EMAIL">Email</option>
        </select>
        <button type="submit" disabled={pending} className={buttonClass("secondary")}>
          {pending ? "Drafting…" : "Draft referral ask"}
        </button>
      </div>
      {state.error ? <p role="alert" className="text-sm text-danger-ink">{state.error}</p> : null}
      {state.message ? <p role="status" className="text-xs text-muted">{state.message}</p> : null}
    </form>
  );
}
