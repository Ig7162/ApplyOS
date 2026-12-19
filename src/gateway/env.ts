import { z } from "zod";

const schema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    DATABASE_URL: z.string().url(),
    REDIS_URL: z.string().url(),
    RUNNER_SECRET_KEY: z.string().min(32),
    GATEWAY_PORT: z.coerce.number().int().default(8081),
    GATEWAY_ALLOWED_ORIGINS: z.string().default("http://localhost:3000").transform((s) => s.split(",").map((o) => o.trim()).filter(Boolean)),
    /**
     * Require the app session cookie on live-view connections (default). Setting `false` is only for
     * wscat-style smoke tests without a browser session and is refused in production.
     */
    GATEWAY_REQUIRE_SESSION: z.enum(["true", "false"]).default("true").transform((v) => v === "true"),
    BETTER_AUTH_SECRET: z.string().min(32).optional(),
    BETTER_AUTH_URL: z.string().url().default("http://localhost:3000"),
  })
  .superRefine((e, ctx) => {
    if (e.GATEWAY_REQUIRE_SESSION && !e.BETTER_AUTH_SECRET) {
      ctx.addIssue({ code: "custom", path: ["BETTER_AUTH_SECRET"], message: "Required while GATEWAY_REQUIRE_SESSION is true" });
    }
    if (!e.GATEWAY_REQUIRE_SESSION && e.NODE_ENV === "production") {
      ctx.addIssue({ code: "custom", path: ["GATEWAY_REQUIRE_SESSION"], message: "Must be true in production" });
    }
  });
export type GatewayEnv = z.infer<typeof schema>;
export const loadGatewayEnv = (source: NodeJS.ProcessEnv = process.env): GatewayEnv => schema.parse(source);
