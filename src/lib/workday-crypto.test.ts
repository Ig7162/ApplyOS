import { describe, expect, it } from "vitest";
import {
  decryptPassword, encryptPassword, generateWorkdayPassword, loadVaultKeyring, PASSWORD_SETS, usableVaultKeyring, VaultKeyMissingError,
} from "./workday-crypto";

const binding = { userId: "u1", tenantHost: "acme.wd1.myworkdayjobs.com" };
const keys = (current: string, previous = "") => loadVaultKeyring({ VAULT_ENCRYPTION_KEY: current, VAULT_ENCRYPTION_KEY_PREVIOUS: previous })!;
const A = "a".repeat(64);
const B = "b".repeat(64);

describe("password generator", () => {
  it("meets the usual Workday rules every time", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 500; i++) {
      const p = generateWorkdayPassword();
      expect(p).toHaveLength(20);
      for (const set of Object.values(PASSWORD_SETS)) expect([...p].some((c) => set.includes(c))).toBe(true);
      expect(p).not.toMatch(/(.)\1|\s/);
      seen.add(p);
    }
    expect(seen.size).toBe(500);
  });
  it("never goes below 12 characters", () => {
    expect(generateWorkdayPassword(12)).toHaveLength(12);
    expect(() => generateWorkdayPassword(11)).toThrow();
  });
});

describe("vault encryption", () => {
  it("round-trips without the plaintext in the envelope", () => {
    const e = encryptPassword("S3cret-sentinel!", binding, keys(A));
    expect(JSON.stringify(e)).not.toContain("S3cret-sentinel");
    expect(decryptPassword(e, binding, keys(A))).toBe("S3cret-sentinel!");
  });
  it("is bound to the user and the tenant", () => {
    const e = encryptPassword("p", binding, keys(A));
    expect(decryptPassword(e, { ...binding, userId: "u2" }, keys(A))).toBeNull();
    expect(decryptPassword(e, { ...binding, tenantHost: "other.wd1.myworkdayjobs.com" }, keys(A))).toBeNull();
  });
  it("reads a previous key after rotation, and nothing without the key", () => {
    const e = encryptPassword("p", binding, keys(A));
    expect(decryptPassword(e, binding, keys(B, A))).toBe("p");
    expect(decryptPassword(e, binding, keys(B))).toBeNull();
    expect(decryptPassword(e, binding, null)).toBeNull();
  });
  it("refuses to encrypt without its own key, and never echoes a bad one", () => {
    expect(loadVaultKeyring({ EEO_ENCRYPTION_KEY: A })).toBeNull();
    expect(() => encryptPassword("p", binding, null)).toThrow(VaultKeyMissingError);
    expect(() => loadVaultKeyring({ VAULT_ENCRYPTION_KEY: "short-sentinel" })).toThrow(/^VAULT_ENCRYPTION_KEY must be 32 bytes[^-]*$/);
    expect(usableVaultKeyring({ VAULT_ENCRYPTION_KEY: "short" })).toBeNull();
  });
});
