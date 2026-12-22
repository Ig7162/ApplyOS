import type { Server } from "node:http";
export function createCdpGuard(opts: { secret: string; chromeHost?: string; chromePort?: number; chromeTimeoutMs?: number }): Server;
