import type { ReactNode } from "react";

export type BadgeVariant = "needs-you" | "active" | "submitted" | "failed" | "prepared" | "verified";

const VARIANT: Readonly<Record<BadgeVariant, string>> = {
  "needs-you": "bg-warn text-warn-ink",
  active: "bg-success text-success-ink",
  submitted: "bg-indigo-badge text-indigo-badge-ink",
  failed: "bg-danger text-danger-ink",
  prepared: "bg-neutral-badge text-neutral-badge-ink",
  verified: "bg-info text-info-ink",
};

export type BadgeStatus = "UNKNOWN_FIELD" | "CAPTCHA" | "LOGIN_REQUIRED" | "WORKDAY_ACCOUNT" | "FINAL_REVIEW" | "AWAITING_HUMAN" | "RUNNING" | "QUEUED" | "SUBMITTED" | "FAILED" | "PREPARED" | "DRAFT" | "APPROVED" | "REJECTED";

const STATUS: Readonly<Record<BadgeStatus, BadgeVariant>> = {
  UNKNOWN_FIELD: "needs-you",
  CAPTCHA: "needs-you",
  LOGIN_REQUIRED: "needs-you",
  WORKDAY_ACCOUNT: "needs-you",
  AWAITING_HUMAN: "needs-you",
  DRAFT: "needs-you",
  // Final review is the user's turn too: amber, not the running colour.
  FINAL_REVIEW: "needs-you",
  RUNNING: "active",
  APPROVED: "verified",
  QUEUED: "prepared",
  PREPARED: "prepared",
  REJECTED: "prepared",
  SUBMITTED: "submitted",
  FAILED: "failed",
};

export const badgeVariantFor = (status: BadgeStatus): BadgeVariant => STATUS[status];

export function Badge({ variant, children }: { variant: BadgeVariant; children: ReactNode }) {
  return <span className={`inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${VARIANT[variant]}`}>{children}</span>;
}
