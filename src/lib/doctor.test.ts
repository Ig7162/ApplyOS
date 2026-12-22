import { describe, expect, it } from "vitest";
import { diagnoseNetwork, parseComposePs, serviceStatus } from "./doctor";

describe("diagnoseNetwork", () => {
  it("reports no internet first", () => {
    expect(diagnoseNetwork({ internet: false, hostDns: false, proxyEgress: false })).toMatchObject({ ok: false, summary: expect.stringContaining("No internet") });
  });
  it("tells host DNS from a proxy problem", () => {
    expect(diagnoseNetwork({ internet: true, hostDns: false, proxyEgress: false })).toMatchObject({ ok: false, summary: expect.stringContaining("Host DNS is broken") });
    expect(diagnoseNetwork({ internet: true, hostDns: true, proxyEgress: false })).toMatchObject({ ok: false, fix: expect.stringContaining("restart egress-proxy") });
  });
  it("host DNS broken but proxy fine is not a run blocker", () => {
    expect(diagnoseNetwork({ internet: true, hostDns: false, proxyEgress: true }).ok).toBe(true);
  });
  it("all good", () => {
    expect(diagnoseNetwork({ internet: true, hostDns: true, proxyEgress: true })).toMatchObject({ ok: true, fix: null });
  });
});

describe("compose ps", () => {
  const out = '{"Service":"worker","State":"running","Health":""}\n{"Service":"egress-proxy","State":"running","Health":"unhealthy"}\n{"Service":"redis","State":"exited","Health":""}';
  it("parses lines and arrays", () => {
    expect(parseComposePs(out)).toHaveLength(3);
    expect(parseComposePs('[{"Service":"a"}]')).toHaveLength(1);
    expect(parseComposePs("")).toEqual([]);
  });
  it("judges services", () => {
    const rows = parseComposePs(out);
    expect(serviceStatus(rows, "worker")).toEqual({ ok: true });
    expect(serviceStatus(rows, "egress-proxy")).toEqual({ ok: false, reason: "health is unhealthy" });
    expect(serviceStatus(rows, "redis")).toEqual({ ok: false, reason: "state is exited" });
    expect(serviceStatus(rows, "gateway")).toEqual({ ok: false, reason: "not created" });
  });
});
