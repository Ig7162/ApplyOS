import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  LocalDiskStorage,
  isValidResumeKey,
  newResumeKey,
  resumeKeyOwner,
  signStorageKey,
  sniffResume,
  verifyStorageToken,
} from "./storage";

const USER = "11111111-2222-3333-4444-555555555555";
const SECRET = "k".repeat(40);
let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "applyos-storage-"));
});
afterAll(async () => rm(dir, { recursive: true, force: true }));

describe("keys", () => {
  it("generates valid keys owned by the user", () => {
    const key = newResumeKey(USER, "pdf");
    expect(isValidResumeKey(key)).toBe(true);
    expect(resumeKeyOwner(key)).toBe(USER);
  });
  it.each(["../etc/passwd", "resumes/../x.pdf", "resumes/a/b.pdf", `resumes/${USER}/../../x.pdf`, "", `resumes/${USER}/x.exe`])(
    "rejects %j",
    (k) => expect(isValidResumeKey(k)).toBe(false),
  );
});

describe("LocalDiskStorage", () => {
  it("round-trips, returns null for missing keys and deletes", async () => {
    const s = new LocalDiskStorage(dir);
    const key = newResumeKey(USER, "pdf");
    await s.put(key, new Uint8Array([1, 2, 3]));
    expect(await s.get(key)).toEqual(new Uint8Array([1, 2, 3]));
    await s.delete(key);
    expect(await s.get(key)).toBeNull();
    await s.delete(key); // idempotent
  });
  it("refuses path-traversal keys", async () => {
    const s = new LocalDiskStorage(dir);
    await expect(s.get("../../etc/passwd")).rejects.toThrow();
    await expect(s.put("resumes/../../x.pdf", new Uint8Array([1]))).rejects.toThrow();
  });
});

describe("sniffResume", () => {
  it("detects pdf and docx by magic bytes", () => {
    expect(sniffResume(new TextEncoder().encode("%PDF-1.7 ..."))?.ext).toBe("pdf");
    expect(sniffResume(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0]))?.ext).toBe("docx");
  });
  it("rejects everything else", () => {
    expect(sniffResume(new TextEncoder().encode("<html>"))).toBeNull();
    expect(sniffResume(new Uint8Array([0x4d, 0x5a]))).toBeNull();
    expect(sniffResume(new Uint8Array())).toBeNull();
  });
});

describe("signed tokens", () => {
  const now = new Date("2026-12-18T12:00:00Z");
  const key = newResumeKey(USER, "pdf");
  it("verifies a fresh token", () => {
    expect(verifyStorageToken(SECRET, signStorageKey(SECRET, key, 60, now), now)).toBe(key);
  });
  it("rejects expired, tampered and wrong-secret tokens", () => {
    const t = signStorageKey(SECRET, key, 60, now);
    expect(verifyStorageToken(SECRET, t, new Date(now.getTime() + 61_000))).toBeNull();
    expect(verifyStorageToken("z".repeat(40), t, now)).toBeNull();
    const [exp, sig] = t.split(".");
    const other = Buffer.from(newResumeKey(USER, "pdf")).toString("base64url");
    expect(verifyStorageToken(SECRET, `${exp}.${sig}.${other}`, now)).toBeNull();
    expect(verifyStorageToken(SECRET, `${Number(exp) + 9999}.${sig}.${t.split(".")[2]}`, now)).toBeNull();
    expect(verifyStorageToken(SECRET, "garbage", now)).toBeNull();
  });
});
