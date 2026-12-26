import { db } from "@/db";
import { logger } from "@/lib/logger";
import { APP_STATUS_CHANNEL, CONTROL_INPUT_TTL_S, controlInputKey, createRedis, noteViewer } from "@/lib/redis";
import { createAuth } from "@/lib/auth-factory";
import { loadGatewayEnv } from "./env";
import { createSessionAuthenticator } from "./session-auth";
import { createGateway, type StatusEvent } from "./server";

async function main() {
  const env = loadGatewayEnv();
  const sub = createRedis(env.REDIS_URL, { blocking: true });
  // A subscriber connection cannot write.
  const redis = createRedis(env.REDIS_URL);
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
    onViewer: (id) => void noteViewer(redis, id).catch(() => logger.warn("could not record the viewer")),
    onControlInput: (id, at) =>
      void redis.set(controlInputKey(id), String(at), "EX", CONTROL_INPUT_TTL_S).catch(() => logger.warn("could not record control input")),
  });
  gateway.server.listen(env.GATEWAY_PORT, () => logger.info({ port: env.GATEWAY_PORT }, "gateway listening"));

  const stop = () => { gateway.close(); sub.disconnect(); redis.disconnect(); process.exit(0); };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

main().catch((e) => {
  logger.fatal({ err: e }, "gateway crashed on startup");
  process.exit(1);
});
