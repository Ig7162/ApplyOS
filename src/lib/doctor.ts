/** Pure parts of `pnpm doctor` (the script in scripts/ops/doctor.ts does the I/O). */

export interface NetworkFacts {
  /** TCP to a public IP (1.1.1.1:443) works from the host. */
  internet: boolean;
  /** The host's own resolver can resolve the job site. */
  hostDns: boolean;
  /** The egress proxy container can open a tunnel to the job site. */
  proxyEgress: boolean;
}

export interface Diagnosis {
  ok: boolean;
  /** One line saying what is wrong, or that all is fine. */
  summary: string;
  /** The one command (or action) that fixes it; null when nothing to do. */
  fix: string | null;
}

export const FLUSH_DNS = "sudo dscacheutil -flushcache && sudo killall -HUP mDNSResponder   (or toggle Wi-Fi off and on)";
export const RESTART_PROXY = "docker compose --profile runtime restart egress-proxy";

/** Tells "no internet", "host DNS broken" and "proxy can't reach the site" apart. */
export function diagnoseNetwork(f: NetworkFacts): Diagnosis {
  if (!f.internet) return { ok: false, summary: "No internet from this computer (cannot reach 1.1.1.1)", fix: "Reconnect Wi-Fi/VPN, then run: pnpm doctor" };
  if (!f.hostDns && f.proxyEgress) {
    return { ok: true, summary: "Host DNS is broken, but the egress proxy (public resolvers) still reaches the site; runs will work. Fix host DNS for your own browser.", fix: FLUSH_DNS };
  }
  if (!f.hostDns) {
    return { ok: false, summary: "Host DNS is broken (this Mac cannot resolve the job site) and the proxy cannot reach it either", fix: FLUSH_DNS };
  }
  if (!f.proxyEgress) {
    return { ok: false, summary: "Internet and host DNS work, but the egress proxy cannot reach the job site (stale proxy state after sleep or a network change)", fix: RESTART_PROXY };
  }
  return { ok: true, summary: "Network path to the job site works (host DNS and egress proxy)", fix: null };
}

export interface ComposePsRow {
  Service?: string;
  State?: string;
  Health?: string;
}

/** `docker compose ps --format json` prints one JSON object per line (older versions: one array). */
export function parseComposePs(output: string): ComposePsRow[] {
  const text = output.trim();
  if (!text) return [];
  const rows: unknown[] = text.startsWith("[") ? (JSON.parse(text) as unknown[]) : text.split("\n").filter(Boolean).map((l) => JSON.parse(l) as unknown);
  return rows.filter((r): r is ComposePsRow => typeof r === "object" && r !== null);
}

export type ServiceStatus = { ok: true } | { ok: false; reason: string };

export function serviceStatus(rows: ComposePsRow[], service: string): ServiceStatus {
  const r = rows.find((x) => x.Service === service);
  if (!r) return { ok: false, reason: "not created" };
  if (r.State !== "running") return { ok: false, reason: `state is ${r.State ?? "unknown"}` };
  if (r.Health && r.Health !== "healthy") return { ok: false, reason: `health is ${r.Health}` };
  return { ok: true };
}
