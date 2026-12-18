import { z } from "zod";

const schema = z.object({
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  RUNNER_SECRET_KEY: z.string().min(32),
  GATEWAY_PORT: z.coerce.number().int().default(8081),
  GATEWAY_ALLOWED_ORIGINS: z.string().default("http://localhost:3000").transform((s) => s.split(",").map((o) => o.trim()).filter(Boolean)),
});
export type GatewayEnv = z.infer<typeof schema>;
export const loadGatewayEnv = (source: NodeJS.ProcessEnv = process.env): GatewayEnv => schema.parse(source);
