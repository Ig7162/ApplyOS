/**
 * The set-once permissions on /setup/permissions: what ApplyOS may tick or sign for the user. Pure. Nothing else is ever
 * offered: background, credit and drug checks, non-competes, marketing, recording or AI-notetaker consent and job offers
 * are always the user's. Text messages have no switch here: only the saved /setup question answers them.
 */
import type { CommonAnswers, PermissionGrants } from "@/db/types";

export const PERMISSION_KEYS = ["terms", "accuracy", "esign", "talent", "demographics", "privacyGate", "arbitration"] as const;
export type PermissionKey = (typeof PERMISSION_KEYS)[number];

export interface Permission {
  key: PermissionKey;
  title: string;
  /** Exactly what happens on the user's behalf. */
  does: string;
  warning?: string;
  submits?: string;
}

export const PERMISSIONS: readonly Permission[] = [
  {
    key: "terms",
    title: "Application terms and privacy notices",
    does: "Ticks boxes that say you read the privacy notice, agree to your application data being processed, or were told AI is used in hiring.",
  },
  {
    key: "accuracy",
    title: "\"My information is true and complete\"",
    does: "Ticks the box certifying that what the application says is true. You are the one certifying it.",
    submits: "If AI wrote any answer on that form, you press Submit yourself.",
  },
  {
    key: "esign",
    title: "Sign with my typed name and today's date",
    does: "Types your name into signature fields, and today's date beside them. This includes the name and date on the voluntary self-identification of disability form, when your saved answer to it has been filled in. The answer itself is never changed.",
    submits: "A form you signed this way is never submitted automatically: you press Submit.",
  },
  {
    key: "talent",
    title: "Keep me in mind for other roles",
    does: "Says yes when a company asks to contact you about future openings. Never marketing or text messages.",
  },
  {
    key: "demographics",
    title: "Let companies process my demographic answers",
    does: "Ticks the box that lets a company collect and store your answers to its voluntary demographic survey. It never changes the answers themselves: those come only from your profile, and stay declined if you haven't given any.",
  },
  {
    key: "privacyGate",
    title: "Press 'Consent & Continue' on a site's privacy notice",
    does: "Some sites (ADP, for one) show a privacy notice before the application and only go on if you agree. This presses their agree button when the notice is about privacy and nothing else. Never Decline, and never anything about marketing, texts, checks, arbitration or cookies.",
  },
  {
    key: "arbitration",
    title: "Accept arbitration agreements",
    does: "Ticks or signs agreements to settle disputes in private arbitration.",
    warning: "Arbitration agreements usually waive your right to sue in court or join a class action.",
    submits: "A form with one is never submitted automatically: you press Submit.",
  },
];

export interface PermissionState {
  on: boolean;
  /** When it was switched on here; null when it was set in the profile. */
  since: string | null;
}

export function permissionState(key: PermissionKey, common: CommonAnswers | null, grants: PermissionGrants): PermissionState {
  const stored: Record<PermissionKey, boolean> = {
    terms: grants.terms?.on ?? common?.autoAcknowledge ?? false,
    accuracy: grants.accuracy?.on ?? common?.autoAcknowledge ?? false,
    esign: (common?.autoESign ?? false) && Boolean(common?.eSignatureName),
    talent: common?.futureOpportunities === true,
    demographics: grants.demographics?.on ?? false,
    privacyGate: grants.privacyGate?.on ?? false,
    arbitration: common?.autoAcceptArbitration ?? false,
  };
  const grant = grants[key];
  return { on: stored[key], since: stored[key] && grant?.on ? grant.at : null };
}
