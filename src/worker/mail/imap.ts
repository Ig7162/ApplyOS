/**
 * Gmail over IMAP, read only. INBOX is opened with EXAMINE and everything is read with BODY.PEEK, so nothing is marked
 * read, moved or deleted. The host is a constant. The library's logger is off and its errors never leave this file.
 */
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { MailError, type MailConnect, type MailCredentials, type MailSession } from "./lookup";
import type { MailHead } from "@/domain/verification-mail";

export const IMAP_HOST = "imap.gmail.com";
export const IMAP_PORT = 993;
/** Enough for any verification mail; attachments past this are cut off. */
const MAX_SOURCE_BYTES = 200_000;

export function imapOptions(credentials: MailCredentials) {
  return {
    host: IMAP_HOST,
    port: IMAP_PORT,
    secure: true,
    auth: { user: credentials.address, pass: credentials.password },
    logger: false as const,
    emitLogs: false,
    disableAutoIdle: true,
    disableBinary: true,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 60_000,
  };
}

const failure = (e: unknown): MailError =>
  e instanceof MailError ? e : new MailError((e as { authenticationFailed?: unknown } | null)?.authenticationFailed === true ? "AUTH_FAILED" : "ERROR");

async function guarded<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (e) {
    throw failure(e);
  }
}

/** The From and Authentication-Results lines of a header block, in the message's own order. */
export function readHeaderLines(block: string): { froms: number; authResults: string | null } {
  const lines = block.replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/);
  const auth = lines.find((l) => /^authentication-results:/i.test(l));
  return {
    froms: lines.filter((l) => /^from:/i.test(l)).length,
    authResults: auth ? auth.slice(auth.indexOf(":") + 1).trim() : null,
  };
}

export const connectGmail: MailConnect = async (credentials, signal) => {
  signal.throwIfAborted();
  const client = new ImapFlow(imapOptions(credentials));
  // An 'error' event with no listener would take the worker down.
  client.on("error", () => {});
  const abort = () => client.close();
  signal.addEventListener("abort", abort, { once: true });
  try {
    await client.connect();
    await client.mailboxOpen("INBOX", { readOnly: true });
  } catch (e) {
    client.close();
    throw failure(e);
  } finally {
    signal.removeEventListener("abort", abort);
  }

  const session: MailSession = {
    search: (query) =>
      guarded(async () => {
        // Gmail shows newly arrived mail only after the next command.
        await client.noop();
        const found = await client.search({ gmraw: query }, { uid: true });
        return found || [];
      }),
    heads: (uids) =>
      guarded(async () => {
        const messages = await client.fetchAll([...uids].join(","), { uid: true, envelope: true, internalDate: true, headers: ["from", "authentication-results"] }, { uid: true });
        return messages.map((m): MailHead => {
          const { froms, authResults } = readHeaderLines(m.headers?.toString("utf8") ?? "");
          const from = m.envelope?.from ?? [];
          return {
            uid: m.uid,
            date: new Date(m.internalDate ?? 0),
            fromName: from[0]?.name ?? "",
            fromAddress: from[0]?.address ?? "",
            fromCount: froms === 1 ? from.length : 0,
            subject: m.envelope?.subject ?? "",
            authResults,
          };
        });
      }),
    body: (uid) =>
      guarded(async () => {
        const message = await client.fetchOne(String(uid), { source: { maxLength: MAX_SOURCE_BYTES } }, { uid: true });
        if (!message || !message.source) return { text: "", html: "" };
        const parsed = await simpleParser(message.source, { skipImageLinks: true, skipTextToHtml: true, skipTextLinks: true, maxHtmlLengthToParse: MAX_SOURCE_BYTES });
        return { text: parsed.text ?? "", html: typeof parsed.html === "string" ? parsed.html : "" };
      }),
    close: async () => {
      try {
        await client.logout();
      } catch {
        client.close();
      }
    },
  };
  return session;
};

/** "Test connection": sign in, open INBOX read-only, sign out. */
export async function testMailLogin(connect: MailConnect, credentials: MailCredentials): Promise<"OK" | "AUTH_FAILED" | "ERROR"> {
  try {
    const session = await connect(credentials, AbortSignal.timeout(30_000));
    await session.close();
    return "OK";
  } catch (e) {
    return e instanceof MailError ? e.code : "ERROR";
  }
}
