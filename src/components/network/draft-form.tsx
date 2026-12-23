"use client";

import { useActionState } from "react";
import { draftReferralAction, type NetworkActionState } from "@/app/network/actions";

const input = "tap rounded-md border border-zinc-300 bg-transparent px-2 py-1 text-sm dark:border-zinc-700";

export function DraftForm({ contactId, role, hasProfile }: { contactId: string; role: string; hasProfile: boolean }) {
  const [state, action, pending] = useActionState<NetworkActionState, FormData>(draftReferralAction, {});
  return (
    <form action={action} className="flex flex-col gap-1">
      <input type="hidden" name="contactId" value={contactId} />
      <div className="flex flex-wrap items-center gap-2">
        <input name="role" defaultValue={role} required maxLength={200} placeholder="Role title" aria-label="Role title" className={input} />
        <select name="channel" defaultValue={hasProfile ? "LINKEDIN" : "EMAIL"} aria-label="Channel" className={input}>
          <option value="LINKEDIN">LinkedIn note</option>
          <option value="EMAIL">Email</option>
        </select>
        <button type="submit" disabled={pending} className="tap text-sm underline disabled:opacity-50">
          {pending ? "Drafting…" : "Draft referral ask"}
        </button>
      </div>
      {state.error ? <p role="alert" className="text-sm text-red-600">{state.error}</p> : null}
      {state.message ? <p role="status" className="text-xs text-zinc-500">{state.message}</p> : null}
    </form>
  );
}
