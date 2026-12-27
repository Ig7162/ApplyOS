import type { Queue } from "bullmq";
import { z } from "zod";
import { noteRequestSchema, type NoteRequest } from "@/domain/hiring-manager";

/** Both travel on the resume-tailor queue (same model, same daily cap) under their own job names. */
export const HIRING_FIND_JOB = "hiring-find";
export const HIRING_NOTE_JOB = "hiring-note";
export const hiringFindPayload = z.object({ userId: z.string().uuid(), applicationId: z.string().uuid() });
export const hiringNotePayload = hiringFindPayload.extend({ request: noteRequestSchema });

const once = { attempts: 1, removeOnComplete: true, removeOnFail: true };

export async function enqueueHiringFind(queue: Queue, userId: string, applicationId: string) {
  return queue.add(HIRING_FIND_JOB, hiringFindPayload.parse({ userId, applicationId }), { ...once, jobId: `hiring-${applicationId}` });
}

export async function enqueueHiringNote(queue: Queue, userId: string, applicationId: string, request: NoteRequest) {
  return queue.add(HIRING_NOTE_JOB, hiringNotePayload.parse({ userId, applicationId, request }), { ...once, jobId: `hiring-note-${applicationId}` });
}
