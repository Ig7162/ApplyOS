import { Writable } from "node:stream";
import pino from "pino";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getMailConnection, saveMailConnection, setMailEnabled } from "@/db/mail-connections";
import { MAIL_WORDS, type MailHead } from "@/domain/verification-mail";
import { loadVaultKeyring } from "@/lib/workday-crypto";
import { createTestDb, seedApplication } from "@/test/pglite";
import { imapOptions, readHeaderLines } from "../mail/imap";
import { MailError, type MailConnect } from "../mail/lookup";
import { processMailTest } from "./mail-test";
import { createRunMail, gaveUpWords, watchInbox, type Inbox } from "./mail-verification";

const keyring = loadVaultKeyring({ VAULT_ENCRYPTION_KEY: "a".repeat(64) })!;
const PAGE = "https://acme.wd5.myworkdayjobs.com/en-US/careers/login";
const PASSWORD = "abcdefghijklmnop";

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(() => t.close());

const logger = () => {
  const lines: string[] = [];
  return { lines, log: pino({ level: "trace" }, new Writable({ write: (c, _e, done) => { lines.push(String(c)); done(); } })) };
};
async function connected() {
  const { user } = await seedApplication(t.db);
  await saveMailConnection(t.db, user.id, { address: "me@gmail.com", appPassword: PASSWORD }, keyring);
  return user.id;
}
const head = (uid: number, over: Partial<MailHead> = {}): MailHead => ({
  uid, date: new Date(), fromName: "Acme", fromAddress: "acme@myworkday.com", fromCount: 1, subject: "Your verification code",
  authResults: "mx.google.com; dmarc=pass header.from=myworkday.com", ...over,
});
function fake(mail: Array<{ head: MailHead; text: string }>) {
  const fetched: number[] = [];
  const queries: string[] = [];
  const connect = vi.fn<MailConnect>(async () => ({
    search: async (q) => {
      queries.push(q);
      return mail.map((m) => m.head.uid);
    },
    heads: async (uids) => mail.filter((m) => uids.includes(m.head.uid)).map((m) => m.head),
    body: async (uid) => {
      fetched.push(uid);
      return { text: mail.find((m) => m.head.uid === uid)!.text, html: "" };
    },
    close: async () => {},
  }));
  return { connect, fetched, queries };
}
const request = { want: "CODE" as const, pageUrl: PAGE };
const signal = () => new AbortController().signal;
const open = async (userId: string, connect: MailConnect, log = logger().log) =>
  createRunMail({ db: t.db, connect, log, keyring: () => keyring, timeoutMs: 100, pollMs: 10 }).open(userId, "Acme");

describe("the run's inbox", () => {
  it("fetches bodies only from the right sender and new mail, and logs counts only", async () => {
    const userId = await connected();
    const m = fake([
      { head: head(1, { fromAddress: "news@shop.test" }), text: "Acme verification code 999999" },
      { head: head(2, { date: new Date(Date.now() - 3_600_000) }), text: "Acme verification code 888888" },
      { head: head(3), text: "Acme verification code 123456" },
    ]);
    const { lines, log } = logger();
    const inbox = (await open(userId, m.connect, log))!;
    expect(m.connect).not.toHaveBeenCalled();
    expect(await inbox.search(request, signal())).toEqual({ outcome: "FOUND", secret: { kind: "CODE", value: "123456" } });
    expect(m.fetched).toEqual([3]);
    expect(m.queries[0]).toMatch(/^after:\d+ from:\(myworkday\.com /);
    expect(await getMailConnection(t.db, userId)).toMatchObject({ status: "OK", lastUsedAt: expect.any(Date) });
    for (const secret of ["123456", PASSWORD, "me@gmail.com", "myworkday", "verification code"]) expect(lines.join("")).not.toContain(secret);
    expect(JSON.parse(lines[0]!)).toMatchObject({ msg: "mail.lookup", outcome: "FOUND", checked: 3 });
    // The same code is never handed out twice.
    expect((await inbox.search(request, signal())).outcome).toBe("NOT_FOUND");
  });

  it("says that a mail from the site was refused, and logs why by code only", async () => {
    const m = fake([{ head: head(1), text: "Acme verification code 123456. Reset your password here." }]);
    const { lines, log } = logger();
    const looked = await (await open(await connected(), m.connect, log))!.search(request, signal());
    expect(looked).toEqual({ outcome: "NOT_FOUND", refused: true });
    expect(gaveUpWords(looked)).toBe(MAIL_WORDS.refused);
    expect(JSON.parse(lines[0]!)).toMatchObject({ msg: "mail.lookup", refused: { never_rule: 1 } });
    expect(lines.join("")).not.toContain("123456");
  });

  it("hands out two codes at most", async () => {
    const mail = [{ head: head(1), text: "Acme verification code 111111" }];
    const m = fake(mail);
    const inbox = (await open(await connected(), m.connect))!;
    await inbox.search(request, signal());
    mail.push({ head: head(2), text: "Acme verification code 222222" });
    expect((await inbox.search(request, signal())).outcome).toBe("FOUND");
    expect(inbox.skips(request)).toBe("limit");
  });

  it("is nothing when off or not connected, and stops after a refused password", async () => {
    const userId = await connected();
    const refused: MailConnect = async () => {
      throw new MailError("AUTH_FAILED");
    };
    expect((await (await open(userId, refused))!.search(request, signal())).outcome).toBe("AUTH_FAILED");
    expect(await open(userId, refused)).toBeNull();
    const off = await connected();
    await setMailEnabled(t.db, off, false);
    expect(await open(off, refused)).toBeNull();
    expect(await open((await seedApplication(t.db)).user.id, refused)).toBeNull();
  });

  it("tests the sign-in and keeps only a status", async () => {
    const userId = await connected();
    const m = fake([]);
    await processMailTest({ data: { userId } }, { db: t.db, connect: m.connect, keyring, log: logger().log });
    expect((await getMailConnection(t.db, userId))!.status).toBe("OK");
    await processMailTest({ data: { userId } }, { db: t.db, connect: async () => { throw new Error(`LOGIN ${PASSWORD}`); }, keyring, log: logger().log });
    expect((await getMailConnection(t.db, userId))!.status).toBe("ERROR");
    expect(m.fetched).toEqual([]);
  });
});

describe("the watch beside the wait", () => {
  const code = { kind: "CODE" as const, value: "123456" };
  const found: Inbox = { skips: () => null, search: async () => ({ outcome: "FOUND", secret: code }) };
  const tick = () => new Promise((r) => setTimeout(r, 5));

  it("gives the secret once, and nothing when the user is typing", async () => {
    for (const busy of [false, true]) {
      const give = vi.fn();
      const watch = watchInbox({ inbox: found, request: { ...request, give }, signal: signal(), userBusy: async () => busy, gaveUp: async () => {} });
      await tick();
      expect(await watch.found()).toBe(!busy);
      expect(await watch.found()).toBe(false);
      expect(give).toHaveBeenCalledTimes(busy ? 0 : 1);
      expect(watch.searching()).toBe(false);
    }
  });

  it("says once that nothing was found", async () => {
    const gaveUp = vi.fn(async () => {});
    const none: Inbox = { skips: () => null, search: async () => ({ outcome: "NOT_FOUND" }) };
    const watch = watchInbox({ inbox: none, request: { ...request, give: () => {} }, signal: signal(), userBusy: async () => false, gaveUp });
    await tick();
    await watch.found();
    await watch.found();
    expect(gaveUp).toHaveBeenCalledTimes(1);
  });
});

describe("the mail client", () => {
  it("talks only to Gmail over TLS, with the library logger off", () => {
    expect(imapOptions({ address: "me@gmail.com", password: PASSWORD })).toMatchObject({ host: "imap.gmail.com", port: 993, secure: true, logger: false });
  });
  it("believes only the topmost Authentication-Results", () => {
    const block = "Authentication-Results: mx.google.com;\r\n dmarc=fail header.from=x.test\r\nFrom: a@x.test\r\nAuthentication-Results: mx.google.com; dmarc=pass header.from=x.test\r\n\r\n";
    const read = readHeaderLines(block);
    expect(read.authResults).toContain("dmarc=fail");
    expect(read.authResults).not.toContain("dmarc=pass");
    expect(read.froms).toBe(1);
  });
});

describe("looking back to when the account was made", () => {
  const DAY = 86_400_000;
  const LINK = "https://acme.wd5.myworkdayjobs.com/en-US/careers/activate/1";
  const mail = (uid: number, daysAgo: number, subject = "Verify your candidate account") => ({
    head: head(uid, { date: new Date(Date.now() - daysAgo * DAY), subject }),
    text: `Acme: verify your account: ${LINK}${uid}`,
  });
  const ask = (since: number) => ({ want: "LINK_OR_CODE" as const, pageUrl: PAGE, since });
  const found = async (items: Array<ReturnType<typeof mail>>, since: number) => {
    const m = fake(items);
    const inbox = (await open(await connected(), m.connect))!;
    return { ...(await inbox.search(ask(since), signal())), m };
  };

  it("takes a message sent after the account was made, the newest first", async () => {
    const r = await found([mail(1, 5), mail(2, 3)], Date.now() - 6 * DAY);
    expect(r.secret).toEqual({ kind: "LINK", value: `${LINK}2` });
    expect(r.m.queries[0]).toContain(`after:`);
    expect(Number(/after:(\d+)/.exec(r.m.queries[0]!)![1]) * 1000).toBeLessThan(Date.now() - 5.9 * DAY);
  });

  it("never looks before the account, nor further than 14 days, and does not wait when there is nothing", async () => {
    expect((await found([mail(1, 3)], Date.now() - DAY)).outcome).toBe("NOT_FOUND");
    const old = await found([mail(1, 15)], Date.now() - 60 * DAY);
    expect(old.outcome).toBe("NOT_FOUND");
    expect(Number(/after:(\d+)/.exec(old.m.queries[0]!)![1]) * 1000).toBeGreaterThan(Date.now() - 14.01 * DAY);
    expect(old.m.queries).toHaveLength(1);
  });

  it("does not open other messages' bodies", async () => {
    const r = await found([mail(1, 2, "New jobs for you")], Date.now() - 3 * DAY);
    expect(r.outcome).toBe("NOT_FOUND");
    expect(r.m.fetched).toEqual([]);
  });

  it("ends the wait when there is nothing, so the run can ask the site to send it again", async () => {
    const nothing = vi.fn();
    const gaveUp = vi.fn(async () => {});
    const inbox: Inbox = { skips: () => null, search: async () => ({ outcome: "NOT_FOUND" }) };
    const watch = watchInbox({ inbox, request: { ...ask(1), give: vi.fn(), nothing }, signal: signal(), userBusy: async () => false, gaveUp });
    await new Promise((r) => setTimeout(r, 5));
    expect(await watch.found()).toBe(true);
    expect(nothing).toHaveBeenCalledOnce();
    expect(gaveUp).not.toHaveBeenCalled();
  });
});
