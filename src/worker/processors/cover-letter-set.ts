/** Handles one SET_COVER_LETTER signal while a run waits for the user. Never fails the run, never logs text. */
import { and, eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import type { Logger } from "pino";
import type { Db } from "@/db/application-transitions";
import { getCoverLetter, getCoverSettings, getCoverSubject, recordCoverEvent, setCoverState } from "@/db/cover-letters";
import { applications } from "@/db/schema";
import { reportEntry, type FillReportEntry } from "@/domain/fill-report";
import { letterPayload } from "@/lib/cover-letter-service";
import { controlInputRecent } from "@/lib/redis";
import type { RunSignal } from "@/queue/signals";
import type { CoverPayload, CoverSet } from "../automation/types";
import type { createReportBuffer } from "./report-buffer";

export const COVER_SET_MESSAGE = "Cover letter added to the form";
export const COVER_MANUAL_MESSAGE = "Couldn't add the cover letter automatically — add it yourself";

export async function setCoverLetterForUser(d: {
  db: Db;
  redis: Pick<Redis, "get">;
  userId: string;
  applicationId: string;
  attempt: number;
  request: Extract<RunSignal, { kind: "SET_COVER_LETTER" }>;
  /** Absent = this handoff cannot take a letter. */
  set?: (letter: CoverPayload) => Promise<CoverSet>;
  report: ReturnType<typeof createReportBuffer>;
  signal: AbortSignal;
  log: Logger;
}): Promise<"SET" | "WAITING" | "FAILED" | "BUSY" | "REFUSED"> {
  const { db, userId, applicationId, request } = d;
  const refuse = () => {
    d.log.warn({ outcome: "REFUSED" }, "cover.set");
    return "REFUSED" as const;
  };
  try {
    if (request.userId !== userId || request.attempt !== d.attempt) return refuse();
    const [app] = await db
      .select({ status: applications.status, attempt: applications.attemptCount })
      .from(applications)
      .where(and(eq(applications.id, applicationId), eq(applications.userId, userId)));
    if (!app || app.status !== "AWAITING_HUMAN" || app.attempt !== d.attempt) return refuse();
    const [row, subject] = await Promise.all([getCoverLetter(db, userId, applicationId), getCoverSubject(db, userId, applicationId)]);
    if (!row?.content || row.id !== request.coverLetterId || row.version !== request.version || row.status !== "APPROVED" || !subject) return refuse();

    if (await controlInputRecent(d.redis, applicationId)) {
      await setCoverState(db, userId, applicationId, { formState: "BUSY" });
      return "BUSY";
    }
    const letter = await letterPayload(row.content.text, subject.resume, await getCoverSettings(db, userId));
    const result: CoverSet = d.set ? await d.set({ ...letter, aiUnread: false }) : { status: "UNAVAILABLE" };
    // The run ended while we worked: its record stands.
    if (d.signal.aborted) return "FAILED";
    d.log.info({ status: result.status }, "cover.set");
    if (result.status === "DEFERRED") {
      await setCoverState(db, userId, applicationId, { formState: "WAITING" });
      return "WAITING";
    }
    const done = result.status === "REPLACED";
    if (done && result.field) {
      const { label, kind, required } = result.field;
      const entry = reportEntry({ label, kind, required, outcome: "FILLED", source: "profile", value: kind === "file" ? letter.file.name : letter.text });
      d.report.replace((e: FillReportEntry) => e.label === entry.label, entry);
      await d.report.flush();
    }
    await recordCoverEvent(db, userId, applicationId, done ? COVER_SET_MESSAGE : COVER_MANUAL_MESSAGE);
    // Last: the card reads this to say how it went.
    await setCoverState(db, userId, applicationId, { formState: done ? "ON_FORM" : "FAILED" });
    return done ? "SET" : "FAILED";
  } catch (e) {
    d.log.warn({ errName: e instanceof Error ? e.name : "unknown" }, "cover letter delivery failed");
    await setCoverState(db, userId, applicationId, { formState: "FAILED" }).catch(() => undefined);
    return "FAILED";
  }
}
