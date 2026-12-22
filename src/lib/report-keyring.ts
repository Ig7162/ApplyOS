import { loadEeoKeyring, type EeoKeyring } from "./eeo-crypto";
import { logger } from "./logger";

/** The key for reading run reports. A malformed key reads as "no key" so the page still renders. */
export function reportKeyring(): EeoKeyring | null {
  try {
    return loadEeoKeyring();
  } catch (e) {
    logger.warn({ errName: e instanceof Error ? e.name : "unknown" }, "report key is unusable");
    return null;
  }
}
