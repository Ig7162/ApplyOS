/** The signed-in user's current proof of one application, ready to show. `userId` must come from verifySession(). */
import type { Db } from "@/db/application-transitions";
import { listProofs } from "@/db/form-proofs";
import { getOvernightSettings } from "@/db/overnight-settings";
import { proofView, type ProofView } from "@/lib/proof-view";
import { storageSigningSecret } from "@/lib/storage-server";

/** In demo mode the labels still need masking by the caller, and no picture links are made. */
export async function loadProofViews(db: Db, userId: string, applicationIds: readonly string[], o: { demo: boolean }): Promise<Map<string, ProofView>> {
  const proofs = await listProofs(db, userId, applicationIds);
  if (proofs.size === 0) return new Map();
  const { timeZone } = await getOvernightSettings(db, userId);
  const signingSecret = o.demo ? undefined : storageSigningSecret();
  return new Map([...proofs].map(([id, proof]) => [id, proofView(proof, { userId, applicationId: id, timeZone, signingSecret })]));
}
