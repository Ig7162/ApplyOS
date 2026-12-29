import { describe, expect, it } from "vitest";
import type { ObjectStorage } from "@/lib/storage";
import { loadResumeFile } from "./resume-loader";

const KEY = "resumes/11111111-1111-1111-1111-111111111111/22222222-2222-2222-2222-222222222222.pdf";
const storage = (data: Uint8Array | null): ObjectStorage => ({ put: async () => undefined, get: async () => data, delete: async () => undefined });
const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 1, 2]);

describe("loadResumeFile", () => {
  it("returns an in-memory payload typed by magic bytes; the run names it after the candidate", async () => {
    const f = await loadResumeFile(storage(pdf), KEY);
    expect(f).toMatchObject({ name: "resume.pdf", mimeType: "application/pdf" });
    expect(f?.buffer.length).toBe(7);
  });
  it("types a docx by its bytes, not the key", async () => {
    const f = await loadResumeFile(storage(new Uint8Array([0x50, 0x4b, 3, 4, 0])), KEY);
    expect(f?.name).toBe("resume.docx");
  });
  it("returns null for no key, a malformed key, a missing file or unknown bytes", async () => {
    expect(await loadResumeFile(storage(pdf), null)).toBeNull();
    expect(await loadResumeFile(storage(pdf), "../etc/passwd")).toBeNull();
    expect(await loadResumeFile(storage(null), KEY)).toBeNull();
    expect(await loadResumeFile(storage(new Uint8Array([1, 2, 3])), KEY)).toBeNull();
  });
});
