import { cardClass } from "@/components/ui/card";
import { loadImproveView } from "@/lib/improvement-status";
import { getRedis } from "@/lib/queue-server";

/** Rendered inside /system, which has already checked that the viewer is an ops admin. */
export async function SelfImprovement() {
  const { state, pullsUrl, issueUrl, openPulls } = await loadImproveView(getRedis(), {
    GITHUB_ISSUES_TOKEN: process.env.GITHUB_ISSUES_TOKEN,
    GITHUB_REPO: process.env.GITHUB_REPO,
  });
  return (
    <section aria-labelledby="improve-title" className={`${cardClass} flex flex-col gap-2 text-sm`}>
      <h2 id="improve-title" className="font-semibold">Self-improvement: {state?.enabled ? "on" : "off"}</h2>
      <p className="text-muted">
        {state?.lastDigestAt ? `Last digest ${new Date(state.lastDigestAt).toLocaleString()}` : "No digest yet"}
        {state ? `: ${state.lastResult}` : ""}
      </p>
      <p className="flex flex-wrap gap-3">
        {pullsUrl ? <a className="tap text-link underline" href={pullsUrl} rel="noreferrer" target="_blank">Open fix PRs{openPulls === null ? "" : ` (${openPulls})`}</a> : null}
        {issueUrl ? <a className="tap text-link underline" href={issueUrl} rel="noreferrer" target="_blank">Last digest issue</a> : null}
      </p>
    </section>
  );
}
