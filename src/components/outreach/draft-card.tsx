"use client";

import { Badge, badgeVariantFor, type BadgeStatus } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { useActionState, useState } from "react";
import {
  approveOutreachAction,
  editOutreachAction,
  markOutreachSentAction,
  rejectOutreachAction,
  reopenOutreachAction,
} from "@/app/outreach/actions";
import type { OutreachActionState } from "@/app/outreach/messages";
import type { OutreachChannel, OutreachStatus } from "@/db/schema";

export interface DraftCardData {
  id: string;
  channel: OutreachChannel;
  status: OutreachStatus;
  recruiterName: string;
  recruiterEmail: string | null;
  recruiterLinkedinUrl: string | null;
  subject: string | null;
  generatedMessage: string;
  editedMessage: string | null;
  contentVersion: number;
  failureReason: string | null;
  company: string | null;
  role: string | null;
}

type ServerAction = (prev: OutreachActionState, formData: FormData) => Promise<OutreachActionState>;

const field =
  fieldClass;
const primary =
  buttonClass("primary");
const secondary = buttonClass("secondary");

const STATUS_BADGE: Readonly<Record<OutreachStatus, BadgeStatus>> = {
  DRAFT: "DRAFT", APPROVED: "APPROVED", SENDING: "RUNNING", SENT: "SUBMITTED", REJECTED: "REJECTED", FAILED: "FAILED",
};

const STATUS_LABEL: Readonly<Record<OutreachStatus, string>> = {
  DRAFT: "NEEDS REVIEW",
  APPROVED: "APPROVED",
  SENDING: "SENDING",
  SENT: "SENT",
  REJECTED: "REJECTED",
  FAILED: "FAILED",
};

/** Only https linkedin.com links are rendered as links; anything else stays plain text. */
function safeLinkedinHref(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    const ok = url.protocol === "https:" && (url.hostname === "linkedin.com" || url.hostname.endsWith(".linkedin.com"));
    return ok ? url.toString() : null;
  } catch {
    return null;
  }
}

function ActionForm(props: {
  action: ServerAction;
  draftId: string;
  expectedVersion?: number;
  label: string;
  pendingLabel: string;
  variant?: "primary" | "secondary" | "danger";
  disabled?: boolean;
}) {
  const [state, formAction, pending] = useActionState<OutreachActionState, FormData>(props.action, {});
  const className = props.variant === "primary" ? primary : props.variant === "danger" ? buttonClass("danger") : secondary;
  return (
    <form action={formAction} className="flex items-center gap-2">
      <input type="hidden" name="draftId" value={props.draftId} />
      {props.expectedVersion !== undefined ? <input type="hidden" name="expectedVersion" value={props.expectedVersion} /> : null}
      <button type="submit" disabled={pending || props.disabled} className={className}>
        {pending ? props.pendingLabel : props.label}
      </button>
      {state.error ? <span role="alert" className="text-sm text-danger-ink">{state.error}</span> : null}
    </form>
  );
}

export function DraftCard({ draft, sendDelaySeconds, readOnly }: {
  draft: DraftCardData;
  sendDelaySeconds: number;
  /** Demo mode: the draft arrives masked, so there is nothing to edit or send. */
  readOnly?: boolean;
}) {
  const effective = draft.editedMessage ?? draft.generatedMessage;
  const editable = !readOnly && (draft.status === "DRAFT" || draft.status === "APPROVED");
  const wasEdited = draft.editedMessage !== null && draft.editedMessage !== draft.generatedMessage;

  const [name, setName] = useState(draft.recruiterName);
  const [email, setEmail] = useState(draft.recruiterEmail ?? "");
  const [linkedin, setLinkedin] = useState(draft.recruiterLinkedinUrl ?? "");
  const [subject, setSubject] = useState(draft.subject ?? "");
  const [message, setMessage] = useState(effective);
  const [copied, setCopied] = useState(false);

  const dirty =
    name !== draft.recruiterName ||
    email !== (draft.recruiterEmail ?? "") ||
    linkedin !== (draft.recruiterLinkedinUrl ?? "") ||
    subject !== (draft.subject ?? "") ||
    message !== effective;

  const [editState, editAction, editPending] = useActionState<OutreachActionState, FormData>(editOutreachAction, {});
  const err = editState.fieldErrors ?? {};
  const profileHref = safeLinkedinHref(draft.recruiterLinkedinUrl);

  async function copyMessage() {
    try {
      await navigator.clipboard.writeText(draft.subject ? `${draft.subject}\n\n${effective}` : effective);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <li className="flex flex-col gap-3 rounded-2xl border border-line bg-card p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-col">
          <span className="font-medium">
            {draft.recruiterName} <span className="text-xs font-normal text-muted">· {draft.channel}</span>
          </span>
          {draft.role && draft.company ? (
            <span className="text-xs text-muted">Re: {draft.role} at {draft.company}</span>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          {wasEdited ? <span className="text-xs text-muted">edited</span> : null}
          <Badge variant={badgeVariantFor(STATUS_BADGE[draft.status])}>{STATUS_LABEL[draft.status]}</Badge>
        </div>
      </div>

      {editable ? (
        <form action={editAction} className="flex flex-col gap-3">
          <input type="hidden" name="draftId" value={draft.id} />
          <input type="hidden" name="expectedVersion" value={draft.contentVersion} />
          {draft.status === "APPROVED" ? (
            <p className="text-sm text-warn-ink">
              {draft.channel === "EMAIL"
                ? `Approved. It is sent about ${sendDelaySeconds} seconds after approval, with replies going to you. Saving a change or rejecting before then cancels it.`
                : "Approved. Send it yourself, then mark it sent."}{" "}
              Saving any change clears the approval.
            </p>
          ) : null}
          <label className="flex flex-col gap-1 text-sm">
            Recruiter name
            <input name="recruiterName" value={name} onChange={(e) => setName(e.target.value)} maxLength={200} required className={field} />
            {err.recruiterName ? <span role="alert" className="text-danger-ink">{err.recruiterName[0]}</span> : null}
          </label>
          {draft.channel === "EMAIL" ? (
            <>
              <label className="flex flex-col gap-1 text-sm">
                Recruiter email
                <input name="recruiterEmail" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required className={field} />
                {err.recruiterEmail ? <span role="alert" className="text-danger-ink">{err.recruiterEmail[0]}</span> : null}
              </label>
              <label className="flex flex-col gap-1 text-sm">
                Subject
                <input name="subject" value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={200} required className={field} />
                {err.subject ? <span role="alert" className="text-danger-ink">{err.subject[0]}</span> : null}
              </label>
            </>
          ) : (
            <label className="flex flex-col gap-1 text-sm">
              LinkedIn profile URL
              <input name="recruiterLinkedinUrl" type="url" value={linkedin} onChange={(e) => setLinkedin(e.target.value)} required className={field} />
              {err.recruiterLinkedinUrl ? <span role="alert" className="text-danger-ink">{err.recruiterLinkedinUrl[0]}</span> : null}
            </label>
          )}
          <label className="flex flex-col gap-1 text-sm">
            Message
            <textarea name="editedMessage" value={message} onChange={(e) => setMessage(e.target.value)} rows={8} maxLength={10000} required className={field} />
            {err.editedMessage ? <span role="alert" className="text-danger-ink">{err.editedMessage[0]}</span> : null}
          </label>
          <div className="flex flex-wrap items-center gap-3">
            <button type="submit" disabled={!dirty || editPending} className={secondary}>
              {editPending ? "Saving…" : "Save changes"}
            </button>
            {editState.error ? <span role="alert" className="text-sm text-danger-ink">{editState.error}</span> : null}
            {editState.message && !editState.error ? (
              <span role="status" className="text-sm text-muted">{editState.message}</span>
            ) : null}
          </div>
        </form>
      ) : (
        <div className="flex flex-col gap-2 text-sm">
          {draft.recruiterEmail ? <span className="text-muted">{draft.recruiterEmail}</span> : null}
          {draft.recruiterLinkedinUrl ? (
            profileHref ? (
              <a href={profileHref} target="_blank" rel="noopener noreferrer" className="truncate text-muted underline">{profileHref}</a>
            ) : (
              <span className="truncate text-muted">{draft.recruiterLinkedinUrl}</span>
            )
          ) : null}
          {draft.subject ? <span className="font-medium">{draft.subject}</span> : null}
          <pre className="whitespace-pre-wrap font-sans">{effective}</pre>
          {draft.status === "FAILED" && draft.failureReason ? (
            <span role="alert" className="text-danger-ink">
              Failed: {draft.failureReason} Check your inbox for a copy before approving it again, in case it did go out.
            </span>
          ) : null}
          {draft.status === "SENDING" ? (
            <span className="text-muted">Sending now. If this stays here, check your inbox for a copy before doing anything else.</span>
          ) : null}
        </div>
      )}

      {readOnly ? <p className="text-xs text-muted">Demo mode: turn it off to edit or send.</p> : null}
      <div className={readOnly ? "hidden" : "flex flex-wrap items-center gap-3"}>
        {draft.status === "DRAFT" ? (
          <ActionForm
            action={approveOutreachAction}
            draftId={draft.id}
            expectedVersion={draft.contentVersion}
            label="Approve"
            pendingLabel="Approving…"
            variant="primary"
            disabled={dirty}
          />
        ) : null}
        {draft.status === "DRAFT" && dirty ? (
          <span className="text-xs text-muted">Save your edits before approving.</span>
        ) : null}
        {draft.status === "APPROVED" ? (
          <>
            <button type="button" onClick={copyMessage} className={secondary}>{copied ? "Copied" : "Copy message"}</button>
            <ActionForm action={markOutreachSentAction} draftId={draft.id} label="I sent it myself" pendingLabel="Saving…" />
          </>
        ) : null}
        {draft.status === "FAILED" ? (
          <ActionForm action={reopenOutreachAction} draftId={draft.id} label="Reopen for review" pendingLabel="Reopening…" />
        ) : null}
        {draft.status === "DRAFT" || draft.status === "APPROVED" ? (
          <ActionForm action={rejectOutreachAction} draftId={draft.id} label="Reject" pendingLabel="Rejecting…" variant="danger" />
        ) : null}
      </div>
    </li>
  );
}
