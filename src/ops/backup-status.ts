// Reads what scripts/server/backup.sh writes to last-status.json. Pure; used by `pnpm doctor` on the server.
import { z } from "zod";

export const BACKUP_STATUS_FILE = "/var/backups/applyos/last-status.json";
export const BACKUP_MAX_AGE_HOURS = 36;

const statusSchema = z.object({
  time: z.string(),
  ok: z.boolean(),
  code: z.string().regex(/^[A-Z_]{0,40}$/),
  size: z.number(),
  lastSuccess: z.string(),
});

export type BackupCheck = { ok: boolean; message: string; fix: string | null };

const FIX = "sudo systemctl start applyos-backup; journalctl -u applyos-backup -n 50";

/** `text` is the status file's content, or null when there is none yet. */
export function checkBackupStatus(text: string | null, now: number): BackupCheck {
  const bad = (message: string): BackupCheck => ({ ok: false, message, fix: FIX });
  if (text === null) return bad("no backup has run yet");
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return bad("the backup status file is unreadable");
  }
  const parsed = statusSchema.safeParse(json);
  if (!parsed.success) return bad("the backup status file is unreadable");
  const { ok, code, lastSuccess } = parsed.data;
  const last = Date.parse(lastSuccess);
  if (Number.isNaN(last)) return bad(`no backup has succeeded yet (${code || "unknown error"})`);
  const hours = Math.floor((now - last) / 3_600_000);
  if (hours >= BACKUP_MAX_AGE_HOURS) return bad(`last good backup is ${hours} hours old${code ? ` (${code})` : ""}`);
  if (!ok) return bad(`last backup failed (${code}); the last good one is ${hours} hours old`);
  if (code) return bad(`last backup was saved, but a later step failed (${code})`);
  return { ok: true, message: `last good backup is ${hours} hours old`, fix: null };
}
