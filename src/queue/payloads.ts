import { z } from "zod";

export const applicationRunPayload = z.object({
  applicationId: z.string().uuid(),
  attempt: z.number().int().nonnegative(),
});
export type ApplicationRunPayload = z.infer<typeof applicationRunPayload>;

/** `version` is the content version the user approved; the worker refuses to send any other version. */
export const outreachSendPayload = z.object({
  draftId: z.string().uuid(),
  version: z.number().int().positive(),
});
export type OutreachSendPayload = z.infer<typeof outreachSendPayload>;

/** `force` relaxes the per-source age check to a short floor (the "Refresh now" button). */
export const jobSyncPayload = z.object({ force: z.boolean().default(false) });
export type JobSyncPayload = z.infer<typeof jobSyncPayload>;
