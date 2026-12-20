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
