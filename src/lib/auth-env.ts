import { z } from "zod";

const schema = z.object({
  BETTER_AUTH_SECRET: z.string().min(32, "BETTER_AUTH_SECRET must be at least 32 characters"),
  BETTER_AUTH_URL: z.string().url().default("http://localhost:3000"),
});

export type AuthEnv = z.infer<typeof schema>;
export const loadAuthEnv = (source: NodeJS.ProcessEnv = process.env): AuthEnv => schema.parse(source);
