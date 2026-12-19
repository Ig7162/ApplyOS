import { db } from "@/db";
import { logger } from "@/lib/logger";
import { APP_STATUS_CHANNEL, createRedis } from "@/lib/redis";
import { createAuth } from "@/lib/auth-factory";
import { loadGatewayEnv } from "./env";
import { createSessionAuthenticator } from "./session-auth";
import { createGateway, type StatusEvent } from "./server";

async function main() {
  const env = loadGatewayEnv();
  const sub = createRedis(env.REDIS_URL, { blocking: true });
  const listeners = new Set<(e: StatusEvent) => void>();

  await sub.subscribe(APP_STATUS_CHANNEL);
  sub.on("message", (_ch, msg) => {
    try {
      const e = JSON.parse(msg) as StatusEvent;
      for (const l of listeners) l(e);
    } catch {
      /* ignore malformed */
    }
  });

  if (!env.GATEWAY_REQUIRE_SESSION) logger.warn("GATEWAY_REQUIRE_SESSION=false: live view does not check the app session (dev only)");

  const gateway = createGateway({
    db,
    secretKey: env.RUNNER_SECRET_KEY,
    allowedOrigins: env.GATEWAY_ALLOWED_ORIGINS,
    authenticate: env.GATEWAY_REQUIRE_SESSION
      ? createSessionAuthenticator(
          createAuth({ db, secret: env.BETTER_AUTH_SECRET!, baseURL: env.BETTER_AUTH_URL, trustedOrigins: env.GATEWAY_ALLOWED_ORIGINS }),
        )
      : undefined,
    statusEvents: { subscribe: (cb) => (listeners.add(cb), () => void listeners.delete(cb)) },
    log: logger,
  });
  gateway.server.listen(env.GATEWAY_PORT, () => logger.info({ port: env.GATEWAY_PORT }, "gateway listening"));

  const stop = () => { gateway.close(); sub.disconnect(); process.exit(0); };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

main().catch((e) => {
  logger.fatal({ err: e }, "gateway crashed on startup");
  process.exit(1);
});
