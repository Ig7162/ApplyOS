import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * Private object storage. Files are addressed only by opaque keys that the server generates;
 * clients never see a public URL, only short-lived signed download URLs.
 */
export interface ObjectStorage {
  put(key: string, data: Uint8Array): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
  delete(key: string): Promise<void>;
}

/** Deleting an account removes every file of that user, whatever it is. */
export interface UserFiles {
  deleteUser(userId: string): Promise<void>;
}

const USER_FOLDERS = ["resumes", "submissions", "runs", "crops", "proofs", "sent"] as const;
const USER_ID_RE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const KEY_RE = /^resumes\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.(pdf|docx)$/;

export function isValidResumeKey(key: string): boolean {
  return KEY_RE.test(key);
}

export const resumeKeyOwner = (key: string): string | null => (isValidResumeKey(key) ? key.split("/")[1] : null);

const SUBMISSION_KEY_RE = /^submissions\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/\d{1,6}-(before|after)\.jpg$/;

const RUN_SNAPSHOT_KEY_RE = /^runs\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/\d{1,6}-\d\.jpg$/;

/** The resume kept with a record of what was sent. */
const SENT_KEY_RE = /^sent\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.(pdf|docx)$/;

export function newSentKey(userId: string, ext: "pdf" | "docx"): string {
  return `sent/${userId}/${randomUUID()}.${ext}`;
}

/** A picture of one field left to the user (domain/question-crops.ts). */
const CROP_KEY_RE = /^crops\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/\d{1,6}-[0-9a-f]{16}\.jpg$/;

/** A picture of a whole filled form, taken with its proof (domain/proof.ts). */
const PROOF_KEY_RE = /^proofs\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/\d{1,6}-[0-5]\.jpg$/;
export const MAX_PROOF_PICTURES = 6;

export function newProofKey(userId: string, applicationId: string, attempt: number, n: number): string {
  return `proofs/${userId}/${applicationId}/${attempt}-${n}.jpg`;
}

export const isValidStorageKey = (key: string): boolean =>
  isValidResumeKey(key) || SENT_KEY_RE.test(key) || SUBMISSION_KEY_RE.test(key) || RUN_SNAPSHOT_KEY_RE.test(key) || CROP_KEY_RE.test(key) || PROOF_KEY_RE.test(key);

/** Derived from the report label, so the page finds a field's picture without a table. */
export function newCropKey(userId: string, applicationId: string, attempt: number, label: string): string {
  return `crops/${userId}/${applicationId}/${attempt}-${createHash("sha256").update(label).digest("hex").slice(0, 16)}.jpg`;
}

export function newRunSnapshotKey(userId: string, applicationId: string, attempt: number, n: number): string {
  return `runs/${userId}/${applicationId}/${attempt}-${n}.jpg`;
}

/** The user a file belongs to; null for anything that is not a server-made key. */
export const storageKeyOwner = (key: string): string | null => (isValidStorageKey(key) ? key.split("/")[1] : null);

export function newSubmissionKey(userId: string, applicationId: string, attempt: number, when: "before" | "after"): string {
  return `submissions/${userId}/${applicationId}/${attempt}-${when}.jpg`;
}

export function newResumeKey(userId: string, ext: "pdf" | "docx"): string {
  return `resumes/${userId}/${randomUUID()}.${ext}`;
}

/** Local-disk storage for development. Swap for S3/GCS (same interface) before real users. */
export class LocalDiskStorage implements ObjectStorage, UserFiles {
  constructor(private readonly root: string) {}

  private resolve(key: string): string {
    if (!isValidStorageKey(key)) throw new Error("Invalid storage key");
    const full = path.resolve(this.root, key);
    if (!full.startsWith(path.resolve(this.root) + path.sep)) throw new Error("Invalid storage key");
    return full;
  }

  async put(key: string, data: Uint8Array): Promise<void> {
    const file = this.resolve(key);
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await writeFile(file, data, { mode: 0o600 });
  }

  async get(key: string): Promise<Uint8Array | null> {
    try {
      return new Uint8Array(await readFile(this.resolve(key)));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw err;
    }
  }

  async delete(key: string): Promise<void> {
    await rm(this.resolve(key), { force: true });
  }

  /** Only ever `<folder>/<user id>`: anything that is not a whole user id is refused, so no other user's file can go. */
  async deleteUser(userId: string): Promise<void> {
    if (!USER_ID_RE.test(userId)) throw new Error("Invalid user id");
    for (const folder of USER_FOLDERS) await rm(path.resolve(this.root, folder, userId), { recursive: true, force: true });
  }

  /** Every stored field or whole-form picture with when it was written: the retention sweep has no table to go by. */
  async listCrops(): Promise<{ key: string; modifiedAt: Date }[]> {
    const under = (dir: string) => readdir(path.resolve(this.root, dir)).catch(() => []);
    const found: { key: string; modifiedAt: Date }[] = [];
    for (const [dir, pattern] of [["crops", CROP_KEY_RE], ["proofs", PROOF_KEY_RE]] as const) {
      for (const user of await under(dir)) {
        for (const app of await under(`${dir}/${user}`)) {
          for (const file of await under(`${dir}/${user}/${app}`)) {
            const key = `${dir}/${user}/${app}/${file}`;
            if (!pattern.test(key)) continue;
            const info = await stat(this.resolve(key)).catch(() => null);
            if (info) found.push({ key, modifiedAt: info.mtime });
          }
        }
      }
    }
    return found;
  }
}

// ---------- Upload validation ----------

export const MAX_RESUME_BYTES = 5 * 1024 * 1024;

export type ResumeKind = { ext: "pdf" | "docx"; contentType: string };

/** Decide the file type from its magic bytes. The client-supplied name and MIME type are ignored. */
export function sniffResume(bytes: Uint8Array): ResumeKind | null {
  const startsWith = (sig: number[]) => sig.every((b, i) => bytes[i] === b);
  if (startsWith([0x25, 0x50, 0x44, 0x46, 0x2d])) return { ext: "pdf", contentType: "application/pdf" }; // %PDF-
  if (startsWith([0x50, 0x4b, 0x03, 0x04])) {
    return { ext: "docx", contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" };
  }
  return null;
}

// ---------- Signed download URLs ----------

function mac(secret: string, key: string, exp: number): string {
  return createHmac("sha256", secret).update(`${exp}.${key}`).digest("base64url");
}

/** Token format: `<exp>.<mac>.<base64url(key)>`. Valid for `ttlSeconds`. */
export function signStorageKey(secret: string, key: string, ttlSeconds: number, now: Date = new Date()): string {
  const exp = Math.floor(now.getTime() / 1000) + ttlSeconds;
  return `${exp}.${mac(secret, key, exp)}.${Buffer.from(key).toString("base64url")}`;
}

export function verifyStorageToken(secret: string, token: string, now: Date = new Date()): string | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [expStr, sig, encKey] = parts;
  const exp = Number(expStr);
  if (!Number.isInteger(exp) || exp < Math.floor(now.getTime() / 1000)) return null;
  let key: string;
  try {
    key = Buffer.from(encKey, "base64url").toString("utf8");
  } catch {
    return null;
  }
  const a = Buffer.from(sig);
  const b = Buffer.from(mac(secret, key, exp));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return isValidStorageKey(key) ? key : null;
}
