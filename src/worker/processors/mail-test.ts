/** "Test connection" from the profile page: one sign-in, the result kept as a status code. */
import type { Job } from "bullmq";
import type { Logger } from "pino";
import type { Db } from "@/db/application-transitions";
import { readMailCredentials, setMailStatus } from "@/db/mail-connections";
import type { VaultKeyring } from "@/lib/workday-crypto";
import { mailTestPayload } from "@/queue/mail-test";
import { testMailLogin } from "../mail/imap";
import type { MailConnect } from "../mail/lookup";

export async function processMailTest(job: Pick<Job, "data">, d: { db: Db; connect: MailConnect; keyring: VaultKeyring | null; log: Logger }): Promise<void> {
  const { userId } = mailTestPayload.parse(job.data);
  const credentials = await readMailCredentials(d.db, userId, d.keyring);
  if (!credentials) {
    // Saved under a key this worker does not have (or nothing saved: no row to mark).
    await setMailStatus(d.db, userId, "ERROR");
    d.log.info({ outcome: "ERROR" }, "mail.test");
    return;
  }
  const outcome = await testMailLogin(d.connect, credentials);
  await setMailStatus(d.db, userId, outcome);
  d.log.info({ outcome }, "mail.test");
}
