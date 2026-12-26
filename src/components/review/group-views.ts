import type { GroupView } from "@/components/review/handoff-groups";
import { db } from "@/db";
import { getDemoSettings } from "@/db/demo-mode";
import { loadSaveOffers } from "@/db/profile-save";
import { getRunReport } from "@/db/run-reports";
import type { HandoffGroup } from "@/domain/handoff-groups";
import { reportKeyring } from "@/lib/report-keyring";

/** What the browser gets of each group, with whether its answer can be kept. `userId` comes from verifySession(). */
export async function groupViews(userId: string, groups: readonly HandoffGroup[]): Promise<GroupView[]> {
  const demo = (await getDemoSettings(db, userId)).on;
  return Promise.all(
    groups.map(async ({ key, label, input, options, members }) => {
      const first = members[0];
      const report = demo || !first ? null : await getRunReport(db, userId, first.applicationId, reportKeyring());
      const view = report?.readable ? report.view : null;
      const offers = view && first ? await loadSaveOffers(db, userId, [...view.needsYou, ...view.filled], reportKeyring()) : {};
      const save = first ? offers[first.label] : undefined;
      return { key, label, input, options, members: members.map(({ applicationId, company }) => ({ applicationId, company })), ...(save ? { save } : {}) };
    }),
  );
}
