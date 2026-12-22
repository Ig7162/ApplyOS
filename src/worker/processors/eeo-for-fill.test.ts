import { describe, expect, it } from "vitest";
import { encryptEeo, parseEeoKey } from "@/lib/eeo-crypto";
import type { EeoDefaults } from "@/db/types";
import { eeoForFill } from "./eeo-for-fill";

const ring = { current: parseEeoKey("a".repeat(64)), previous: [] };
const other = { current: parseEeoKey("b".repeat(64)), previous: [] };
const saved = (consentedAt: string | null): EeoDefaults => ({
  gender: "Male", raceEthnicity: ["White"], hispanicLatino: true, veteranStatus: "DECLINE", disabilityStatus: "DECLINE", consentedAt,
});
const ID = "11111111-1111-1111-1111-111111111111";

describe("eeoForFill", () => {
  it("returns the answers (without the consent stamp) when consented", () => {
    const r = eeoForFill(encryptEeo(saved("2026-01-01T00:00:00.000Z"), ID, ring), ID, () => ring);
    expect(r).toEqual({ unavailable: false, eeo: { gender: "Male", raceEthnicity: ["White"], hispanicLatino: true, veteranStatus: "DECLINE", disabilityStatus: "DECLINE" } });
  });
  it("no consent -> null, not 'unavailable'", () => {
    expect(eeoForFill(encryptEeo(saved(null), ID, ring), ID, () => ring)).toEqual({ eeo: null, unavailable: false });
  });
  it("wrong key, missing key, wrong profile id and a malformed key are all 'unavailable' and never throw", () => {
    const env = encryptEeo(saved("2026-01-01T00:00:00.000Z"), ID, ring);
    expect(eeoForFill(env, ID, () => other)).toEqual({ eeo: null, unavailable: true });
    expect(eeoForFill(env, ID, () => null)).toEqual({ eeo: null, unavailable: true });
    expect(eeoForFill(env, "22222222-2222-2222-2222-222222222222", () => ring)).toEqual({ eeo: null, unavailable: true });
    expect(eeoForFill(env, ID, () => { throw new Error("bad key"); })).toEqual({ eeo: null, unavailable: true });
    expect(eeoForFill({ ct: "garbage" }, ID, () => ring)).toEqual({ eeo: null, unavailable: true });
  });
});
