/** A filler's proof for tests that fake the page (the real check is domain/proof.ts and worker/automation/proof.ts). */
import { assembleProof, judgePage } from "@/domain/proof";
import type { StepProof } from "@/worker/automation/proof";

export const fakeProofResult = (ok = true) => assembleProof([judgePage([{ label: "Resume", kind: "file", required: true, filled: ok }], [], 1)], [], new Date());

export function fakeProof(ok: () => boolean = () => true): StepProof {
  return { result: fakeProofResult(ok()), cover: [], pictures: [], askedUser: false, again: async () => ({ result: fakeProofResult(ok()), cover: [] }) };
}
