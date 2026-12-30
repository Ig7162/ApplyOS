/**
 * What a screen shows of a stored proof (db/form-proofs.ts): counts, labels, when, and short-lived links to the pictures.
 * The caller masks it in demo mode and passes `pictures: false` there.
 */
import type { StoredProof } from "@/db/form-proofs";
import { notTheForm } from "@/domain/ending";
import { PROBLEM_TEXT, proofLine, REASON_TEXT } from "@/domain/proof";
import { newProofKey, signStorageKey } from "@/lib/storage";

export interface ProofView {
  proven: boolean;
  /** The page was no application, so its answers are not counted as checked. */
  notApplication?: boolean;
  line: string;
  when: string;
  problems: string[];
  pages: { page: number; checked: string[]; open: { label: string; why: string }[] }[];
  pictures: string[];
}

export function formatCheckedAt(at: string, timeZone: string): string {
  const options = { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" } as const;
  try {
    return new Intl.DateTimeFormat("en-US", { ...options, timeZone }).format(new Date(at));
  } catch {
    return new Intl.DateTimeFormat("en-US", { ...options, timeZone: "UTC" }).format(new Date(at));
  }
}

export function proofView(
  proof: StoredProof,
  o: { userId: string; applicationId: string; timeZone: string; /** Absent = no picture links (demo mode). */ signingSecret?: string | undefined },
): ProofView {
  const { result } = proof;
  const secret = o.signingSecret;
  return {
    proven: proof.proven,
    ...(notTheForm(proof) ? { notApplication: true } : {}),
    line: proofLine(result),
    when: formatCheckedAt(result.at, o.timeZone),
    problems: result.problems.map((p) => PROBLEM_TEXT[p]),
    pages: result.pages
      .map((p) => ({ page: p.page, checked: p.proven, open: p.unproven.map((u) => ({ label: u.label, why: REASON_TEXT[u.reason] })) }))
      .filter((p) => p.checked.length + p.open.length > 0),
    pictures: secret
      ? Array.from({ length: proof.pictures }, (_, n) => `/api/files/${signStorageKey(secret, newProofKey(o.userId, o.applicationId, proof.attempt, n), 300)}`)
      : [],
  };
}
