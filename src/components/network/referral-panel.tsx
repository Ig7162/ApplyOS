import { FeatureCard } from "@/components/ui/feature-card";
import Link from "next/link";
import { db } from "@/db";
import { contactsAtCompany } from "@/db/contacts";
import { demoContact, loadDemo } from "@/db/demo-mode";
import { listReferralAsks } from "@/db/referral-asks";
import type { Contact, ReferralAsk } from "@/db/schema";
import { REFERRAL_STATUSES, type ReferralStatus } from "@/domain/contacts";
import { deleteReferralAction, setReferralStatusAction } from "@/app/network/actions";
import { CopyButton } from "@/components/live/copy-button";
import { DraftForm } from "./draft-form";

const SHOWN = 5;
const STATUS_LABELS: Record<ReferralStatus, string> = {
  DRAFT: "Draft",
  SENT_BY_USER: "I sent it",
  REPLIED: "They replied",
  REFERRED: "Referred me",
};

function Ask({ ask, name }: { ask: ReferralAsk; name: string }) {
  return (
    <div className="flex flex-col gap-2 rounded-md bg-soft p-3 text-sm">
      <span className="text-xs text-muted">{ask.channel === "EMAIL" ? "Email" : "LinkedIn note"} · {ask.role}</span>
      {ask.subject ? <span className="font-medium">{ask.subject}</span> : null}
      <p className="whitespace-pre-wrap break-words">{ask.message}</p>
      <div className="flex flex-wrap items-center gap-3">
        <CopyButton text={ask.message} label={`message to ${name}`} />
        <form action={setReferralStatusAction} className="flex flex-wrap items-center gap-2">
          <input type="hidden" name="id" value={ask.id} />
          {REFERRAL_STATUSES.map((s) => (
            <button key={s} type="submit" name="status" value={s} aria-pressed={ask.status === s} className={`min-h-11 rounded-full px-3 text-xs ${ask.status === s ? "bg-primary font-semibold text-on-primary" : "border border-line-strong bg-card"}`}>
              {STATUS_LABELS[s]}
            </button>
          ))}
        </form>
        <form action={deleteReferralAction}>
          <input type="hidden" name="id" value={ask.id} />
          <button type="submit" className="tap text-xs font-medium text-danger-ink underline">Delete draft</button>
        </form>
      </div>
    </div>
  );
}

function Person({ contact, asks, role, demo }: { contact: Contact; asks: ReferralAsk[]; role: string; demo: boolean }) {
  const name = `${contact.firstName} ${contact.lastName}`.trim();
  return (
    <li className="flex flex-col gap-2 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="min-w-0 break-words text-sm">
          <span className="font-medium">{name}</span>
          {contact.title ? ` · ${contact.title}` : ""}
          <span className="text-muted">
            {contact.relationship === "other" ? "" : ` · ${contact.relationship}`}
            {contact.uncwAlum ? (demo ? " · Alum" : " · UNCW") : ""}
          </span>
        </span>
        <span className="flex gap-3 text-sm">
          {contact.profileUrl ? (
            <a href={contact.profileUrl} target="_blank" rel="noopener noreferrer" className="tap underline">Open profile</a>
          ) : null}
          {contact.email ? <span className="break-all text-muted">{contact.email}</span> : null}
        </span>
      </div>
      {demo ? null : <DraftForm contactId={contact.id} role={role} hasProfile={contact.profileUrl !== null} />}
      {asks.map((a) => (
        <Ask key={a.id} ask={a} name={name} />
      ))}
    </li>
  );
}

/** Who the user knows at one company, best first. Renders nothing when there is nobody. */
export async function ReferralPanel({ userId, company, role, first, defaultOpen = false }: { userId: string; company: string; role: string; first?: string | undefined; defaultOpen?: boolean }) {
  // `first` is a contact the user picked: listed on top even when others rank higher.
  const people = (await contactsAtCompany(db, userId, company)).sort((a, b) => Number(b.id === first) - Number(a.id === first));
  if (people.length === 0) return null;
  const top = people.slice(0, SHOWN);
  const asks = await listReferralAsks(db, userId, top.map((p) => p.id));
  const demo = await loadDemo(db, userId);
  const shown = top.map((p) => demoContact(demo, p, asks.filter((a) => a.contactId === p.id)));
  return (
    <FeatureCard
      collapsible
      defaultOpen={defaultOpen}
      title="People you know"
      status={`You know ${people.length} ${people.length === 1 ? "person" : "people"} at ${company}`}
    >
      <p className="text-xs text-muted">ApplyOS never sends these. Copy the message and send it yourself.</p>
      <ul className="flex flex-col divide-y divide-line">
        {shown.map((p) => (
          <Person key={p.contact.id} contact={p.contact} asks={p.asks} role={role} demo={demo.on} />
        ))}
      </ul>
      {people.length > SHOWN ? (
        <Link href={`/network?q=${encodeURIComponent(company)}`} className="text-sm underline">See everyone</Link>
      ) : null}
    </FeatureCard>
  );
}
