import { z } from "zod";

export const applicationRunPayload = z.object({
  applicationId: z.string().uuid(),
  attempt: z.number().int().nonnegative(),
});
export type ApplicationRunPayload = z.infer<typeof applicationRunPayload>;
