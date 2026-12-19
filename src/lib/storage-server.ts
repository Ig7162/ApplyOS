import "server-only";
import { createHmac } from "node:crypto";
import path from "node:path";
import { loadAuthEnv } from "./auth-env";
import { LocalDiskStorage, type ObjectStorage } from "./storage";

const g = globalThis as unknown as { applyosStorage?: ObjectStorage };

export function getStorage(): ObjectStorage {
  g.applyosStorage ??= new LocalDiskStorage(path.resolve(process.env.STORAGE_DIR ?? ".data/uploads"));
  return g.applyosStorage;
}

/** Separate key for download URLs, derived so it needs no extra secret to manage. */
export function storageSigningSecret(): string {
  return createHmac("sha256", loadAuthEnv().BETTER_AUTH_SECRET).update("applyos:storage-url:v1").digest("hex");
}
