import { describe, expect, it } from "vitest";
import { eeoDefaultsSchema, type EeoDefaults } from "@/db/types";
import {
  decryptEeo,
  EeoDecryptionError,
  EeoKeyNotFoundError,
  encryptEeo,
  isEeoEnvelope,
  isSensitiveEeo,
  loadEeoKeyring,
  parseEeoKey,
  type EeoKeyring,
} from "./eeo-crypto";

const HEX_A = "a".repeat(64);
const HEX_B = "b".repeat(64);

const keyringOf = (current: string, previous: string[] = []): EeoKeyring => ({
  current: parseEeoKey(current),
  previous: previous.map(parseEeoKey),
});

const answers: EeoDefaults = eeoDefaultsSchema.parse({
  gender: "Female",
  raceEthnicity: ["Asian"],
  hispanicLatino: false,
  veteranStatus: "Not a veteran",
  disabilityStatus: "DECLINE",
  consentedAt: "2026-12-20T12:00:00.000Z",
});

describe("parseEeoKey / loadEeoKeyring", () => {
  it("accepts 64 hex characters or base64 of 32 bytes, and they can name the same key", () => {
    const hex = parseEeoKey(HEX_A);
    const b64 = parseEeoKey(Buffer.from(HEX_A, "hex").toString("base64"));
    expect(hex.id).toBe(b64.id);
    expect(hex.key).toHaveLength(32);
  });

  it("rejects short keys without echoing them", () => {
    let message = "";
    try {
      parseEeoKey("supersecret-but-too-short");
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toMatch(/32 bytes/);
    expect(message).not.toContain("supersecret");
  });

  it("returns null when no key is set and reads previous keys", () => {
    expect(loadEeoKeyring({})).toBeNull();
    expect(loadEeoKeyring({ EEO_ENCRYPTION_KEY: "  " })).toBeNull();
    const ring = loadEeoKeyring({ EEO_ENCRYPTION_KEY: HEX_A, EEO_ENCRYPTION_KEY_PREVIOUS: `${HEX_B}, ${"c".repeat(64)}` });
    expect(ring?.previous).toHaveLength(2);
  });
});

describe("encryptEeo / decryptEeo", () => {
  const ring = keyringOf(HEX_A);
  const profileId = "3b241101-e2bb-4255-8caf-4136c566a962";

  it("round-trips and keeps the answers out of the ciphertext", () => {
    const envelope = encryptEeo(answers, profileId, ring);
    expect(isEeoEnvelope(envelope)).toBe(true);
    expect(decryptEeo(envelope, profileId, ring)).toEqual(answers);
    const stored = JSON.stringify(envelope);
    for (const secret of ["Female", "Asian", "veteran", "2026-12-20"]) expect(stored).not.toContain(secret);
  });

  it("uses a fresh IV every time", () => {
    const a = encryptEeo(answers, profileId, ring);
    const b = encryptEeo(answers, profileId, ring);
    expect(a.iv).not.toBe(b.iv);
    expect(a.ct).not.toBe(b.ct);
  });

  it("refuses ciphertext copied to another profile", () => {
    const envelope = encryptEeo(answers, profileId, ring);
    expect(() => decryptEeo(envelope, "11111111-1111-4111-8111-111111111111", ring)).toThrow();
  });

  it("detects tampering with the ciphertext, tag or IV", () => {
    const envelope = encryptEeo(answers, profileId, ring);
    const flip = (b64: string) => {
      const bytes = Buffer.from(b64, "base64");
      bytes[0] = (bytes[0] ?? 0) ^ 1;
      return bytes.toString("base64");
    };
    expect(() => decryptEeo({ ...envelope, ct: flip(envelope.ct) }, profileId, ring)).toThrow();
    expect(() => decryptEeo({ ...envelope, tag: flip(envelope.tag) }, profileId, ring)).toThrow();
    expect(() => decryptEeo({ ...envelope, iv: flip(envelope.iv) }, profileId, ring)).toThrow();
  });

  it("uses typed errors that never quote the data", () => {
    const envelope = encryptEeo(answers, profileId, ring);
    expect(() => decryptEeo(envelope, profileId, keyringOf(HEX_B))).toThrow(EeoKeyNotFoundError);
    expect(() => decryptEeo(envelope, "11111111-1111-4111-8111-111111111111", ring)).toThrow(EeoDecryptionError);
    try {
      decryptEeo({ ...envelope, ct: Buffer.from("garbage").toString("base64") }, profileId, ring);
    } catch (err) {
      expect((err as Error).message).not.toMatch(/Female|Asian/);
    }
  });

  it("fails with the wrong key and succeeds through the previous-key list after a rotation", () => {
    const envelope = encryptEeo(answers, profileId, ring);
    expect(() => decryptEeo(envelope, profileId, keyringOf(HEX_B))).toThrow();
    const rotated = keyringOf(HEX_B, [HEX_A]);
    expect(decryptEeo(envelope, profileId, rotated)).toEqual(answers);
    expect(encryptEeo(answers, profileId, rotated).kid).toBe(rotated.current.id);
  });

  it("does not mistake plaintext answers for an envelope, or the reverse", () => {
    expect(isEeoEnvelope(answers)).toBe(false);
    expect(isEeoEnvelope({ ...encryptEeo(answers, profileId, ring), gender: "Female" })).toBe(false);
  });
});

describe("isSensitiveEeo", () => {
  it("is false only for no consent and all DECLINE", () => {
    expect(isSensitiveEeo(eeoDefaultsSchema.parse({}))).toBe(false);
    expect(isSensitiveEeo(eeoDefaultsSchema.parse({ consentedAt: "2026-12-20T12:00:00.000Z" }))).toBe(true);
    expect(isSensitiveEeo(eeoDefaultsSchema.parse({ gender: "Female" }))).toBe(true);
  });
});
