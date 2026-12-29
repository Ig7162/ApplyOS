/** What changed on one application's form since the user last looked. `userId` must come from verifySession(). */
import type { ChangesView } from "@/components/review/changes-note";
import type { Db } from "@/db/application-transitions";
import { getOvernightSettings } from "@/db/overnight-settings";
import { compareWithSeen, type RunReport } from "@/db/run-reports";
import type { EeoKeyring } from "@/lib/eeo-crypto";
import { formatCheckedAt } from "@/lib/proof-view";

export async function loadChanges(db: Db, userId: string, applicationId: string, report: RunReport | null, keyring: EeoKeyring | null): Promise<ChangesView | null> {
  const compared = await compareWithSeen(db, userId, applicationId, report, keyring);
  if (!compared) return null;
  const { timeZone } = await getOvernightSettings(db, userId);
  return { when: formatCheckedAt(compared.at.toISOString(), timeZone), changes: compared.changes, hidden: compared.hidden };
}
