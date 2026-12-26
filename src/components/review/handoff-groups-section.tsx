import { groupViews } from "@/components/review/group-views";
import { HandoffGroups } from "@/components/review/handoff-groups";
import { db } from "@/db";
import { loadHandoffGroups } from "@/db/handoff-groups";
import { reportKeyring } from "@/lib/report-keyring";

/** Questions several applications are stopped on. `userId` must come from verifySession(). */
export async function HandoffGroupsSection({ userId }: { userId: string }) {
  const groups = await loadHandoffGroups(db, userId, reportKeyring());
  return (
    <HandoffGroups
      banner
      groups={await groupViews(userId, groups)}
    />
  );
}
