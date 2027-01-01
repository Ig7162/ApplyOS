"use client";

import { buttonClass } from "@/components/ui/button";
import { menuItemClass } from "@/components/ui/menu-item";
import { fieldClass } from "@/components/ui/field";
import { useActionState } from "react";
import { deleteAllContactsAction, importContactsAction, saveContactAction, type NetworkActionState } from "@/app/network/actions";
import { RELATIONSHIPS } from "@/domain/company-match";

const input = fieldClass;
const button = buttonClass("primary", "self-start");

function Result({ state }: { state: NetworkActionState }) {
  if (state.error) return <p role="alert" className="text-sm text-danger-ink">{state.error}</p>;
  return state.message ? <p role="status" className="text-sm text-muted">{state.message}</p> : null;
}

export function ImportForm() {
  const [state, action, pending] = useActionState<NetworkActionState, FormData>(importContactsAction, {});
  return (
    <form action={action} className="flex flex-col gap-2">
      <label className="flex flex-col gap-1 text-sm">
        Connections.csv
        <input type="file" name="file" accept=".csv,text/csv" required className="text-sm" />
      </label>
      <button type="submit" disabled={pending} className={button}>{pending ? "Importing…" : "Import"}</button>
      <Result state={state} />
    </form>
  );
}

export interface ContactFields {
  id: string;
  firstName: string;
  lastName: string;
  company: string;
  title: string;
  profileUrl: string | null;
  email: string | null;
  relationship: (typeof RELATIONSHIPS)[number];
  uncwAlum: boolean;
  notes: string;
}

/** Adds a contact, or edits the one given. */
export function ContactForm({ contact }: { contact?: ContactFields }) {
  const [state, action, pending] = useActionState<NetworkActionState, FormData>(saveContactAction, {});
  const text = (name: keyof ContactFields, label: string, type = "text") => (
    <label className="flex flex-col gap-1 text-sm">
      {label}
      <input type={type} name={name} defaultValue={(contact?.[name] as string | null | undefined) ?? ""} className={input} />
    </label>
  );
  return (
    <form action={action} className="grid gap-2 pt-2 sm:grid-cols-2">
      {contact ? <input type="hidden" name="id" value={contact.id} /> : null}
      {text("firstName", "First name")}
      {text("lastName", "Last name")}
      {text("company", "Company")}
      {text("title", "Title")}
      {text("profileUrl", "LinkedIn profile link", "url")}
      {text("email", "Email (optional)", "email")}
      <label className="flex flex-col gap-1 text-sm">
        How you know them
        <select name="relationship" defaultValue={contact?.relationship ?? "other"} className={input}>
          {RELATIONSHIPS.map((r) => (
            <option key={r} value={r}>{r}</option>
          ))}
        </select>
      </label>
      <label className="tap flex items-center gap-2 text-sm">
        <input type="checkbox" name="uncwAlum" defaultChecked={contact?.uncwAlum} /> UNCW alum
      </label>
      <label className="flex flex-col gap-1 text-sm sm:col-span-2">
        Notes
        <textarea name="notes" rows={2} maxLength={2000} defaultValue={contact?.notes ?? ""} className={input} />
      </label>
      <button type="submit" disabled={pending} className={button}>{contact ? "Save" : "Add contact"}</button>
      <Result state={state} />
    </form>
  );
}

export function DeleteAllForm() {
  return (
    <form
      action={deleteAllContactsAction}
      onSubmit={(e) => {
        if (!window.confirm("Delete every contact and referral draft? This cannot be undone.")) e.preventDefault();
      }}
    >
      <button type="submit" className={`${menuItemClass} text-danger-ink`}>Delete all contacts</button>
    </form>
  );
}
