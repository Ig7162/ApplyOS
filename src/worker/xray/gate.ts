/**
 * The run job's question about the X-ray: start now, or look again in a moment? Every failure answers "start now", so
 * reading a form ahead can never lose or block a run.
 */
import type { Logger } from "pino";
import type { Db } from "@/db/application-transitions";
import { getXray, getXraySettings, loadXrayViews, releaseXray, requestXray } from "@/db/xray";
import { xrayEligible, xrayGate } from "@/domain/xray";
import type { EeoKeyring } from "@/lib/eeo-crypto";

export interface XrayGateDeps {
  db: Db;
  keyring: EeoKeyring | null;
  enqueueLook(applicationId: string): Promise<void>;
  log: Logger;
}

export interface GatedApp {
  id: string;
  userId: string;
  url: string;
  fastLane: boolean;
  overnightHold: boolean;
  attemptCount: number;
  startedAt: Date | null;
}

/** Milliseconds to wait before asking again, or null to run. */
export async function xrayHold(d: XrayGateDeps, app: GatedApp, now = new Date()): Promise<number | null> {
  try {
    // "Do it now", overnight runs, retries and reopened forms never wait.
    if (app.fastLane || app.overnightHold || app.attemptCount > 0 || app.startedAt !== null) return null;
    const row = await getXray(d.db, app.userId, app.id);
    if (row?.releasedAt) return null;
    const settings = await getXraySettings(d.db, app.userId);
    if (!row) {
      if (!xrayEligible({ ...app, enabled: settings.enabled })) return null;
      await requestXray(d.db, app.userId, app.id, now);
      await d.enqueueLook(app.id);
      return 5000;
    }
    if (!settings.enabled) {
      await releaseXray(d.db, app.userId, app.id, now);
      return null;
    }
    let asks = 0;
    if (row.state === "DONE") {
      const [view] = await loadXrayViews(d.db, app.userId, d.keyring, { applicationIds: [app.id] });
      asks = view?.summary.ask ?? 0;
    }
    const gate = xrayGate(row, asks, settings.waitMinutes, now);
    if (gate.action === "wait") return gate.ms;
    if (gate.release) await releaseXray(d.db, app.userId, app.id, now);
    return null;
  } catch (e) {
    d.log.warn({ errName: e instanceof Error ? e.name : "unknown" }, "xray.gate_failed");
    return null;
  }
}
