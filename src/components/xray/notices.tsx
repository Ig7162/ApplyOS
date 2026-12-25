/** Server components: the banner, the held groups and each application's "Form read" line. */
import Link from "next/link";
import { liftHoldAction, runAnywayAction } from "@/app/review/xray/actions";
import { buttonClass } from "@/components/ui/button";
import { db } from "@/db";
import { loadDemo } from "@/db/demo-mode";
import { loadXrayViews, type XrayView } from "@/db/xray";
import { loadAskBoard } from "@/db/xray-ask";
import { heldGroups } from "@/db/xray-batch";
import { listApplications } from "@/db/applications";
import { formLine, type FormLine } from "@/domain/xray-line";
import { reportKeyring } from "@/lib/report-keyring";

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/** "Answer 6 questions for 9 jobs". `userId` must come from verifySession(). */
export async function XrayBanner({ userId }: { userId: string }) {
  const board = await loadAskBoard(db, userId, reportKeyring());
  if (board.ask.length === 0) return null;
  return (
    <Link href="/review/xray" className="flex min-h-11 items-center justify-between gap-3 rounded-xl border border-line-strong bg-card px-4 py-3 text-sm font-medium">
      <span>Answer {plural(board.ask.length, "question")} for {plural(board.applications, "job")}</span>
      <span aria-hidden>→</span>
    </Link>
  );
}

/** Groups held after a test run went wrong, with the two ways on. */
export async function HeldGroups({ userId }: { userId: string }) {
  const groups = await heldGroups(db, userId);
  if (groups.length === 0) return null;
  const rows = (await loadDemo(db, userId)).mask(await listApplications(db, userId));
  return (
    <>
      {groups.map((g) => {
        const companies = [...new Set(rows.filter((r) => g.applicationIds.includes(r.id)).map((r) => r.company))].join(", ");
        return (
          <section key={g.family} aria-label="On hold" className="flex flex-col gap-2 rounded-xl border border-line-strong bg-card p-4">
            <p className="text-sm font-medium">{plural(g.applicationIds.length, "application")} on hold</p>
            <p className="text-sm text-muted">
              A test run on the same kind of site didn&apos;t work, so {companies || "the rest"} {g.applicationIds.length === 1 ? "is" : "are"} waiting.
              They start by themselves within 6 hours.
            </p>
            <form action={liftHoldAction} className="flex flex-wrap gap-2">
              <input type="hidden" name="family" value={g.family} />
              <button type="submit" name="how" value="test" className={buttonClass("secondary")}>Run one more test</button>
              <button type="submit" name="how" value="all" className={buttonClass("ghost")}>Run anyway</button>
            </form>
          </section>
        );
      })}
    </>
  );
}

export function XrayLineView({ applicationId, line }: { applicationId: string; line: FormLine }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
      <span>{line.text}</span>
      {line.waiting ? (
        <>
          <Link href="/review/xray" className="tap text-link underline">Answer</Link>
          <form action={runAnywayAction}>
            <input type="hidden" name="id" value={applicationId} />
            <button type="submit" className="tap min-h-11 text-link underline">Run anyway</button>
          </form>
        </>
      ) : null}
    </div>
  );
}

const lineOf = (view: XrayView): FormLine =>
  formLine({ state: view.row.state, code: view.row.code, coverage: view.row.coverage, releasedAt: view.row.releasedAt, summary: view.summary });

/** The lines for the queued applications among these. Counts and fixed words only. */
export async function xrayLines(userId: string, queuedIds: readonly string[]): Promise<Map<string, FormLine>> {
  const views = await loadXrayViews(db, userId, reportKeyring(), { applicationIds: queuedIds });
  return new Map(views.map((v) => [v.applicationId, lineOf(v)]));
}

/** The queued state of the live page. */
export async function XrayQueuedNote({ userId, applicationId }: { userId: string; applicationId: string }) {
  const line = (await xrayLines(userId, [applicationId])).get(applicationId);
  return line ? <div className="mb-3 rounded-lg bg-inset px-3 py-2"><XrayLineView applicationId={applicationId} line={line} /></div> : null;
}
