/** The shape of GET /api/tailored-resumes/status. Types only: safe to import from client components. */
import type { Generation } from "@/domain/tailored-card-state";
import type { Proposal } from "./rewrite-proposals";

export interface TailorStatus {
  generation: Generation;
  rowId: string | null;
  version: number | null;
  appStatus: string;
  resumeUsed: string | null;
  proposals: Record<string, Proposal>;
}
