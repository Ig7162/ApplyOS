import type { ReactNode } from "react";

export type BadgeVariant = "needs-you" | "active" | "submitted" | "failed" | "prepared";

const VARIANT: Readonly<Record<BadgeVariant, string>> = {
  "needs-you": "bg-warn text-warn-ink",
  active: "bg-teal-badge text-teal-badge-ink",
  submitted: "bg-indigo-badge text-indigo-badge-ink",
  failed: "bg-danger text-danger-ink",
  prepared: "bg-neutral-badge text-neutral-badge-ink",
};

export type BadgeStatus = "UNKNOWN_FIELD" | "CAPTCHA" | "LOGIN_REQUIRED" | "WORKDAY_ACCOUNT" | "FINAL_REVIEW" | "AWAITING_HUMAN" | "RUNNING" | "QUEUED" | "SUBMITTED" | "FAILED" | "PREPARED" | "DRAFT" | "APPROVED" | "REJECTED";

const STATUS: Readonly<Record<BadgeStatus, BadgeVariant>> = {
  UNKNOWN_FIELD: "needs-you",
  CAPTCHA: "needs-you",
  LOGIN_REQUIRED: "needs-you",
  WORKDAY_ACCOUNT: "needs-you",
  AWAITING_HUMAN: "needs-you",
  DRAFT: "needs-you",
  FINAL_REVIEW: "active",
  RUNNING: "active",
  APPROVED: "active",
  QUEUED: "prepared",
  PREPARED: "prepared",
  REJECTED: "prepared",
  SUBMITTED: "submitted",
  FAILED: "failed",
};

export const badgeVariantFor = (status: BadgeStatus): BadgeVariant => STATUS[status];

export function Badge({ variant, children }: { variant: BadgeVariant; children: ReactNode }) {
  return <span className={`inline-flex shrink-0 items-center rounded-full px-3 py-1 text-xs font-medium ${VARIANT[variant]}`}>{children}</span>;
}
