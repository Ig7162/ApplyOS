import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { Writable } from "node:stream";
import { eq, sql } from "drizzle-orm";
import { Redis } from "ioredis";
import pino from "pino";
import { chromium, type Browser } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applicationEvents, applications, candidateProfiles, workdayAccounts } from "@/db/schema";
import { getOwnedLiveSummary } from "@/db/application-queries";
import { getRunReport } from "@/db/run-reports";
import { getRunTimeline } from "@/db/run-timeline";
import { createWorkdayAccount, getPreparedWorkdayPrompt, getWorkdayAccount, getWorkdayPrompt, readWorkdayPassword } from "@/db/workday-accounts";
import { buildDiagnosticsBundle, filterLogLines } from "@/lib/diagnostics-bundle";
import { parseEeoKey } from "@/lib/eeo-crypto";
import { setWorkdayAutoCreate } from "@/db/workday-accounts";
import { approveWorkdayChoice, reopenForOwnSignIn } from "@/lib/workday-approval";
import { loadVaultKeyring } from "@/lib/workday-crypto";
import { takePendingChoice } from "@/lib/workday-pending-choice";
import { sendRunSignal } from "@/queue/enqueue";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import { createGenericFiller } from "../automation/generic-filler";
import type { PageLike } from "../automation/types";
import type { DockerClient } from "../docker/client";
import { loadWorkerEnv } from "../env";
import { processApplicationRun, type RunDeps } from "./application-run";
import { saveMailConnection } from "@/db/mail-connections";
import type { MailConnect } from "../mail/lookup";
import { createRunMail } from "./mail-verification";

/**
 * The whole Workday flow: real processor, real generic filler, real Chrome, against an imitation of Workday's markup.
 * No network: every request is answered below. Skipped where no Chrome is installed (set CHROME_PATH).
 */
const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p !== undefined && existsSync(p));
const HOST = "acme.wd5.myworkdayjobs.com";
const JOB = `https://${HOST}/en-US/careers/job/1`;
const PORT = 7300 + Math.floor(Math.random() * 400);
const keyring = loadVaultKeyring({ VAULT_ENCRYPTION_KEY: "a".repeat(64) })!;

let redisProc: ChildProcess;
let redis: Redis;
let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
let browser: Browser;

const header = `<header><button data-automation-id="utilityButtonSignIn">Sign In</button></header>`;
const button = (label: string) => `<div style="position:relative;width:200px;height:40px">
  <button aria-hidden="true" tabindex="-2" style="width:100%;height:100%">${label}</button>
  <div data-automation-id="click_filter" role="button" tabindex="0" aria-label="${label}" style="position:absolute;inset:0"></div></div>`;

const WALL = `<!doctype html><title>Sign in</title>${header}<main><div id="box"></div></main><script>
const create = \`<h2>Create Account</h2>
  <label>Email Address* <input data-automation-id="email" type="text" id="email"></label>
  <label>Password* <input data-automation-id="password" type="password" id="password"></label>
  <label>Verify New Password* <input data-automation-id="verifyPassword" type="password" id="verify"></label>
  <input data-automation-id="beecatcher" name="website" style="position:absolute;left:-9999px">
  <label><input type="checkbox" id="terms"> Yes, I have read and consent to the terms and conditions</label>
  ${button("Create Account")}<p id="msg" role="alert"></p>
  <p>Already have an account? <button data-automation-id="signInLink" id="swap">Sign In</button></p>\`;
const signin = \`<h2>Sign In</h2>
  <label>Email Address* <input data-automation-id="email" type="text" id="email"></label>
  <label>Password* <input data-automation-id="password" type="password" id="password"></label>
  ${button("Sign In")}<p id="msg" role="alert"></p>
  <button data-automation-id="createAccountLink" id="swap">Create Account</button>\`;
const box = document.getElementById('box');
function show(html) {
  box.innerHTML = html;
  const signing = html === signin;
  document.getElementById('swap').onclick = () => show(signing ? create : signin);
  box.querySelector('[data-automation-id="click_filter"]').onclick = async () => {
    const v = (id) => (document.getElementById(id) || {}).value;
    const res = await fetch(signing ? '/__signin' : '/__create', { method: 'POST', body: JSON.stringify({ email: v('email'), password: v('password'), verify: v('verify'), terms: (document.getElementById('terms') || {}).checked }) });
    const out = await res.json();
    if (out.error) document.getElementById('msg').textContent = out.error;
    else if (signing) location.reload();
    else show(signin);
  };
}
show(create);
</script>`;

const FORM = `<!doctype html><title>Apply</title>${header}<main><h1>My Information</h1><form>
  <label for="first">First name *</label><input id="first" required>
  <label for="mail">Email *</label><input id="mail" type="email" required>
  <button type="button">Submit</button></form></main>`;

/** The imitation employer. */
function employer(opts: { signInFails?: boolean; mustVerify?: boolean; canResend?: boolean; linkExpires?: boolean } = {}) {
  const state = { account: null as { email: string; password: string } | null, signedIn: false, creates: 0, signIns: 0, verified: false, resends: 0 };
  const serve = async (context: Awaited<ReturnType<Browser["newContext"]>>) => {
    await context.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      const html = (body: string) => route.fulfill({ contentType: "text/html", body });
      const json = (body: object) => route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
      if (url.hostname !== HOST) return route.abort();
      if (url.pathname === "/__create") {
        const b = route.request().postDataJSON() as { email: string; password: string; verify: string; terms: boolean };
        state.creates += 1;
        if (!b.terms || b.password !== b.verify) return json({ error: "Please complete the form" });
        state.account = { email: b.email, password: b.password };
        return json({});
      }
      if (url.pathname === "/__signin") {
        const b = route.request().postDataJSON() as { email: string; password: string };
        state.signIns += 1;
        if (opts.signInFails || (opts.mustVerify && !state.verified) || b.email !== state.account?.email || b.password !== state.account.password) return json({ error: "Wrong email or password" });
        state.signedIn = true;
        return json({});
      }
      if (url.pathname === "/__resend") {
        state.resends += 1;
        return json({});
      }
      if (url.pathname.includes("/activate/")) {
        if (opts.linkExpires && url.pathname.endsWith("/old")) return html("<!doctype html><title>Expired</title><main><p>This verification link has expired.</p></main>");
        state.verified = true;
        return html("<!doctype html><title>Done</title><main><p>Your email is verified.</p></main>");
      }
      if (url.pathname.endsWith("/applyManually")) {
        const resend = `<button type="button" onclick="fetch('/__resend', { method: 'POST' })">Resend Account Verification</button>`;
        return html(state.signedIn ? FORM : opts.canResend ? WALL.replace("<main>", `<main>${resend}`) : WALL);
      }
      if (url.pathname.endsWith("/apply")) return html(`<!doctype html>${header}<main><h2>Start Your Application</h2><a href="${JOB}/apply/applyManually">Apply Manually</a></main>`);
      return html(`<!doctype html><title>Engineer</title>${header}<main><h1>Engineer</h1><p>${"Build things. ".repeat(20)}</p><a href="${JOB}/apply">Apply</a></main>`);
    });
  };
  return { state, serve };
}

beforeAll(async () => {
  if (!executablePath) return;
  redisProc = spawn("redis-server", ["--port", String(PORT), "--save", "", "--appendonly", "no"], { stdio: "ignore" });
  redis = new Redis(`redis://127.0.0.1:${PORT}`, { maxRetriesPerRequest: null, retryStrategy: () => 100 });
  await redis.ping();
  ctx = await createTestDb();
  db = ctx.db;
  browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--no-proxy-server"] });
});
afterAll(async () => {
  if (!executablePath) return;
  await browser.close();
  redis.disconnect();
  redisProc.kill("SIGTERM");
  await ctx.close();
});

const docker: DockerClient = {
  createAndStart: async () => "cid-1",
  waitHealthy: async () => {},
  inspectRunner: async () => ({ status: "running", exitCode: null, oomKilled: false, logTail: "" }),
  runnerAddress: async () => "172.30.0.5",
  stopAndRemove: async () => {},
  forceRemove: async () => {},
  listManaged: async () => [],
};

async function start(site: ReturnType<typeof employer>, opts: { autoAcknowledge?: boolean; autoCreate?: boolean; waitMs?: number; inbox?: { connect: MailConnect; appPassword: string } } = {}) {
  const seeded = await seedApplication(db, { jobUrl: JOB });
  await db.update(candidateProfiles).set({ commonAnswers: { autoAcknowledge: opts.autoAcknowledge ?? true } as never }).where(eq(candidateProfiles.id, seeded.profile.id));
  if (opts.autoCreate) await setWorkdayAutoCreate(db, seeded.user.id, true);
  if (opts.inbox) await saveMailConnection(db, seeded.user.id, { address: seeded.user.email, appPassword: opts.inbox.appPassword }, keyring);
  const context = await browser.newContext();
  await site.serve(context);
  let page = await context.newPage();
  const lines: string[] = [];
  const env = loadWorkerEnv({
    DATABASE_URL: "postgres://x", REDIS_URL: `redis://127.0.0.1:${PORT}`, RUNNER_SECRET_KEY: "k".repeat(32),
    HUMAN_WAIT_TIMEOUT_MS: String(opts.waitMs ?? 30_000), RUN_TIMEOUT_MS: "90000", MAX_ACTIVE_RUNS: "1000", MAX_RUNNERS: "1000",
  } as never);
  const eeoKey = { current: parseEeoKey("c".repeat(64)), previous: [] };
  const deps: RunDeps = {
    db, redis, createBlockingRedis: () => new Redis(`redis://127.0.0.1:${PORT}`, { maxRetriesPerRequest: null }),
    docker, env, seccompProfileJson: "{}", loadResume: async () => null, active: new Map(),
    filler: createGenericFiller({ settlePauseMs: 50, settleIdleMs: 1000, formWaitMs: 2000, pollMs: 100, lateFrameWaitMs: 100 }),
    connectBrowser: async () => ({ page: async () => page as unknown as PageLike, close: async () => {} }),
    log: pino({ level: "trace" }, new Writable({ write: (chunk, _e, done) => { lines.push(String(chunk)); done(); } })),
    vaultKeyring: () => keyring, eeoKeyring: () => eeoKey, preflight: async () => ({ ok: true }),
  };
  if (opts.inbox) deps.mail = createRunMail({ db, connect: opts.inbox.connect, log: deps.log, keyring: () => keyring, timeoutMs: 20_000, pollMs: 100 });
  let attempt = 0;
  const run = () => processApplicationRun({ data: { applicationId: seeded.app.id, attempt } } as never, undefined, deps);
  let done = run();
  const row = async () => (await db.select().from(applications).where(eq(applications.id, seeded.app.id)))[0]!;
  const waitFor = async (reason: string, count: number) => {
    for (let i = 0; i < 300; i++) {
      const events = await db.select().from(applicationEvents).where(eq(applicationEvents.applicationId, seeded.app.id));
      const r = await row();
      if (r.status === "AWAITING_HUMAN" && events.filter((e) => e.toStatus === "AWAITING_HUMAN").length === count) {
        expect(r.humanActionReason).toBe(reason);
        return (await getOwnedLiveSummary(db, r.userId, r.id))?.humanActionDetail ?? "";
      }
      if (r.status === "FAILED") throw new Error(`run failed: ${r.failureReason}`);
      await new Promise((res) => setTimeout(res, 100));
    }
    throw new Error(`never waited for ${reason}; now ${JSON.stringify(await row())}`);
  };
  const signal = (kind: "RESUME" | "CANCEL") => sendRunSignal(redis, seeded.app.id, { kind, attempt, actor: "USER", userId: seeded.user.id, at: new Date().toISOString() });
  const finish = async () => {
    await signal("CANCEL");
    await done;
    await context.close();
  };
  /** The worker's run for a reopened application, in a fresh tab. */
  const reopen = async (next: number) => {
    await done;
    attempt = next;
    page = await context.newPage();
    done = run();
  };
  return { ...seeded, lines, waitFor, signal, finish, reopen, row, done: () => done, page: () => page };
}

/** Every row of every table, as one string. */
async function dumpDatabase(): Promise<string> {
  const tables = await db.execute(sql`select tablename from pg_tables where schemaname = 'public'`);
  const out: unknown[] = [];
  for (const t of tables.rows as Array<{ tablename: string }>) out.push((await db.execute(sql.raw(`select * from "${t.tablename}"`))).rows);
  return JSON.stringify(out);
}

describe.skipIf(!executablePath)("a Workday run", () => {
  it("opens the emailed verification link by itself and carries on; the link and app password appear nowhere", async () => {
    const appPassword = "qzjxkvwpqzjxkvwp";
    const token = "tok-7f3a9c1e55";
    const subject = "Verify your candidate account 7731";
    const link = `https://${HOST}/en-US/careers/activate/${token}`;
    let bodies = 0;
    const connect: MailConnect = async (credentials) => {
      expect(credentials.password).toBe(appPassword);
      return {
        search: async () => [1],
        heads: async () => [{
          uid: 1, date: new Date(), fromName: "Acme", fromAddress: "acme@myworkday.com", fromCount: 1, subject,
          authResults: "mx.google.com; dkim=pass header.i=@myworkday.com; dmarc=pass header.from=myworkday.com",
        }],
        body: async () => {
          bodies += 1;
          return { text: "", html: `<p>Acme candidate account.</p><a href="${link}">Verify email</a>` };
        },
        close: async () => {},
      };
    };
    const site = employer({ mustVerify: true });
    const r = await start(site, { inbox: { connect, appPassword } });
    await r.waitFor("WORKDAY_ACCOUNT", 1);
    await approveWorkdayChoice(db, redis, { userId: r.user.id, applicationId: r.app.id, choice: "CREATE_ACCOUNT", keyring });
    await r.waitFor("FINAL_REVIEW", 3);
    expect(site.state).toMatchObject({ verified: true, creates: 1, signIns: 1 });
    expect(bodies).toBe(1);
    await r.finish();

    const report = await getRunReport(db, r.user.id, r.app.id, { current: parseEeoKey("c".repeat(64)), previous: [] });
    const timeline = JSON.stringify(await getRunTimeline(db, r.user.id, r.app.id));
    expect(timeline).toContain("Confirmed your email automatically");
    const logs = r.lines.join("");
    expect(logs).toContain('"msg":"mail.lookup"');
    const diagnostics = buildDiagnosticsBundle({
      applicationId: r.app.id, generatedAt: new Date(), build: "t", status: "FAILED", attempt: 0, failureCode: null, failureReason: null,
      createdAt: new Date(), updatedAt: new Date(), events: [], counts: null, fields: [], logLines: filterLogLines(logs, r.app.id),
    });
    for (const [where, text] of Object.entries({ database: await dumpDatabase(), report: JSON.stringify(report), timeline, logs, diagnostics })) {
      for (const secret of [appPassword, token, subject, "myworkday.com"]) expect(text.includes(secret), `${where}: ${secret}`).toBe(false);
    }
  }, 90_000);

  it("creates nothing until asked, then creates, waits for verification, signs in and fills; the password appears nowhere", async () => {
    const site = employer();
    const r = await start(site);
    expect(await r.waitFor("WORKDAY_ACCOUNT", 1)).toMatch(/needs a Workday account/);
    expect(site.state.creates).toBe(0);
    expect(await db.select().from(workdayAccounts).where(eq(workdayAccounts.userId, r.user.id))).toEqual([]);

    expect(await approveWorkdayChoice(db, redis, { userId: r.user.id, applicationId: r.app.id, choice: "CREATE_ACCOUNT", keyring })).toEqual({ ok: true });
    expect(await r.waitFor("WORKDAY_ACCOUNT", 2)).toMatch(/Check your email/);
    expect(site.state.creates).toBe(1);
    expect(site.state.signIns).toBe(0);
    const account = (await getWorkdayAccount(db, r.user.id, HOST))!;
    expect(account).toMatchObject({ status: "PENDING_VERIFICATION", company: "Acme", email: r.user.email });
    const password = (await readWorkdayPassword(db, r.user.id, account.id, keyring))!;
    expect(site.state.account?.password).toBe(password);

    await r.signal("RESUME");
    await r.waitFor("FINAL_REVIEW", 3);
    expect(site.state.signIns).toBe(1);
    expect((await getWorkdayAccount(db, r.user.id, HOST))!.status).toBe("ACTIVE");
    await r.finish();

    const report = await getRunReport(db, r.user.id, r.app.id, { current: parseEeoKey("c".repeat(64)), previous: [] });
    const timeline = await getRunTimeline(db, r.user.id, r.app.id);
    expect(report?.readable).toBe(true);
    const logs = r.lines.join("");
    expect(logs).toContain("workday.sign_in");
    const diagnostics = buildDiagnosticsBundle({
      applicationId: r.app.id, generatedAt: new Date(), build: "t", status: "FAILED", attempt: 0, failureCode: null, failureReason: null,
      createdAt: new Date(), updatedAt: new Date(), events: [], counts: null, fields: [], logLines: filterLogLines(logs, r.app.id),
    });
    for (const [where, text] of Object.entries({ database: await dumpDatabase(), report: JSON.stringify(report), timeline: JSON.stringify(timeline), logs, diagnostics })) {
      expect(text.includes(password), where).toBe(false);
    }
  }, 90_000);

  it("signs in by itself with an active account, and after one failure marks it NEEDS_USER and hands off", async () => {
    const site = employer({ signInFails: true });
    const seededHost = HOST;
    const r = await start(site);
    await r.waitFor("WORKDAY_ACCOUNT", 1);
    await approveWorkdayChoice(db, redis, { userId: r.user.id, applicationId: r.app.id, choice: "CREATE_ACCOUNT", keyring });
    await r.waitFor("WORKDAY_ACCOUNT", 2);
    await r.signal("RESUME");
    // Our own new account may just be unverified: asked once more, and not written off.
    expect(await r.waitFor("WORKDAY_ACCOUNT", 3)).toMatch(/Check your email/);
    expect((await getWorkdayAccount(db, r.user.id, seededHost))!.status).toBe("PENDING_VERIFICATION");
    await r.signal("RESUME");
    expect(await r.waitFor("LOGIN_REQUIRED", 4)).toMatch(/did not work/);
    expect(site.state.signIns).toBe(2);
    expect((await getWorkdayAccount(db, r.user.id, seededHost))!.status).toBe("NEEDS_USER");
    await r.finish();
  }, 90_000);

  it("leaves the terms box and the button to the user without the opt-in", async () => {
    const site = employer();
    const r = await start(site, { autoAcknowledge: false });
    await r.waitFor("WORKDAY_ACCOUNT", 1);
    await approveWorkdayChoice(db, redis, { userId: r.user.id, applicationId: r.app.id, choice: "CREATE_ACCOUNT", keyring });
    expect(await r.waitFor("WORKDAY_ACCOUNT", 2)).toMatch(/^Almost done: Acme's form needs you to tick the terms box/);
    expect(site.state.creates).toBe(0);
    expect((await getWorkdayPrompt(db, r.user.id, r.app.id))?.finish).toMatch(/^Almost done/);

    // Resumed without doing it: asked again, nothing signed in, the account not written off.
    await r.signal("RESUME");
    expect(await r.waitFor("WORKDAY_ACCOUNT", 3)).toMatch(/^Almost done/);
    expect(site.state.signIns).toBe(0);
    expect((await getWorkdayAccount(db, r.user.id, HOST))!.status).toBe("PENDING_VERIFICATION");

    await r.page().locator("#terms").check();
    await r.page().locator('[data-automation-id="click_filter"]').click();
    await r.page().locator("h2", { hasText: "Sign In" }).waitFor();
    await r.signal("RESUME");
    await r.waitFor("FINAL_REVIEW", 4);
    expect(site.state.signIns).toBe(1);
    await r.finish();
  }, 90_000);

  it("stops re-asking after three times and hands the sign-in over", async () => {
    const site = employer();
    const r = await start(site, { autoAcknowledge: false });
    await r.waitFor("WORKDAY_ACCOUNT", 1);
    await approveWorkdayChoice(db, redis, { userId: r.user.id, applicationId: r.app.id, choice: "CREATE_ACCOUNT", keyring });
    for (let n = 2; n <= 5; n++) {
      await r.waitFor("WORKDAY_ACCOUNT", n);
      await r.signal("RESUME");
    }
    await r.waitFor("LOGIN_REQUIRED", 6);
    expect(site.state.signIns).toBe(0);
    expect((await getWorkdayAccount(db, r.user.id, HOST))!.status).toBe("PENDING_VERIFICATION");
    await r.finish();
  }, 90_000);

  it("takes the choice made on a prepared application's card into the reopened run, once", async () => {
    const site = employer();
    const r = await start(site, { waitMs: 3000 });
    await r.done();
    expect(await r.row()).toMatchObject({ status: "FAILED", failureCode: "PREPARED" });
    expect(await getPreparedWorkdayPrompt(db, r.user.id, r.app.id)).toMatchObject({ tenantHost: HOST, prepared: true, account: null });

    const tap = await approveWorkdayChoice(db, redis, { userId: r.user.id, applicationId: r.app.id, choice: "CREATE_ACCOUNT", keyring });
    expect(tap).toEqual({ ok: true, reopened: { id: r.app.id, attempt: 1 } });
    // Nobody else's run, and no other tenant's wall, can use it.
    expect(await takePendingChoice(redis, crypto.randomUUID(), r.app.id, HOST)).toBeNull();
    expect(await takePendingChoice(redis, r.user.id, r.app.id, "other.wd5.myworkdayjobs.com")).toBeNull();

    await r.reopen(1);
    // Straight to verification: the account was not asked about again.
    expect(await r.waitFor("WORKDAY_ACCOUNT", 2)).toMatch(/Check your email/);
    expect(site.state.creates).toBe(1);
    expect(await takePendingChoice(redis, r.user.id, r.app.id, HOST)).toBeNull();
    await r.finish();
  }, 90_000);

  it("with the setting on, creates the account without a tap and still waits for the user to verify", async () => {
    const site = employer();
    const r = await start(site, { autoCreate: true });
    expect(await r.waitFor("WORKDAY_ACCOUNT", 1)).toMatch(/Check your email/);
    expect(site.state.creates).toBe(1);
    const account = (await getWorkdayAccount(db, r.user.id, HOST))!;
    expect(account.status).toBe("PENDING_VERIFICATION");
    const password = (await readWorkdayPassword(db, r.user.id, account.id, keyring))!;
    expect(await dumpDatabase()).not.toContain(password);
    expect(r.lines.join("")).not.toContain(password);
    await r.finish();
  }, 90_000);

  it("with the setting on, the terms box is still the user's without that opt-in", async () => {
    const site = employer();
    const r = await start(site, { autoCreate: true, autoAcknowledge: false });
    expect(await r.waitFor("WORKDAY_ACCOUNT", 1)).toMatch(/^Almost done: /);
    expect(site.state.creates).toBe(0);
    await r.finish();
  }, 90_000);

  it("with the setting on, \"I'll sign in myself\" on a parked application creates nothing", async () => {
    const site = employer();
    const r = await start(site, { waitMs: 3000 });
    await r.done();
    await setWorkdayAutoCreate(db, r.user.id, true);
    expect((await reopenForOwnSignIn(db, redis, { userId: r.user.id, applicationId: r.app.id })).ok).toBe(true);
    await r.reopen(1);
    await r.waitFor("WORKDAY_ACCOUNT", 2);
    expect(site.state.creates).toBe(0);
    await r.finish();
  }, 90_000);
});

/** An account an earlier run made and left unverified, and the run that signs in to it. */
describe.skipIf(!executablePath)("verifying an account from an earlier run", () => {
  const APP_PASSWORD = "qzjxkvwpqzjxkvwp";
  const DAY = 86_400_000;

  async function olderAccount(site: ReturnType<typeof employer>, mail: () => Array<{ uid: number; date: Date; path: string }>) {
    const connect: MailConnect = async () => ({
      search: async () => mail().map((m) => m.uid),
      heads: async (uids) => mail().filter((m) => uids.includes(m.uid)).map((m) => ({
        uid: m.uid, date: m.date, fromName: "Acme", fromAddress: "acme@myworkday.com", fromCount: 1, subject: "Verify your candidate account",
        authResults: "mx.google.com; dmarc=pass header.from=myworkday.com",
      })),
      body: async (uid) => ({ text: "", html: `<p>Acme candidate account.</p><a href="https://${HOST}/en-US/careers/activate/${mail().find((m) => m.uid === uid)!.path}">Verify email</a>` }),
      close: async () => {},
    });
    const r = await start(site, { inbox: { connect, appPassword: APP_PASSWORD } });
    await r.waitFor("WORKDAY_ACCOUNT", 1);
    const password = "Aa1!aaaaaaaaaaaaaaaa";
    await createWorkdayAccount(db, r.user.id, { tenantHost: HOST, company: "Acme", email: r.user.email, password }, keyring);
    await db.update(workdayAccounts).set({ createdAt: new Date(Date.now() - 4 * DAY) }).where(eq(workdayAccounts.userId, r.user.id));
    site.state.account = { email: r.user.email, password };
    await approveWorkdayChoice(db, redis, { userId: r.user.id, applicationId: r.app.id, choice: "USE_SAVED_ACCOUNT", keyring });
    return r;
  }
  const filled = async (r: Awaited<ReturnType<typeof olderAccount>>, userId: string) => {
    for (let i = 0; i < 600 && (await r.row()).humanActionReason !== "FINAL_REVIEW"; i++) await new Promise((res) => setTimeout(res, 100));
    expect(await r.row()).toMatchObject({ status: "AWAITING_HUMAN", humanActionReason: "FINAL_REVIEW" });
    expect((await getWorkdayAccount(db, userId, HOST))!.status).toBe("ACTIVE");
  };

  it("finds the days-old email, opens its link and signs in", async () => {
    const site = employer({ mustVerify: true, canResend: true });
    const r = await olderAccount(site, () => [{ uid: 1, date: new Date(Date.now() - 3 * DAY), path: "good" }]);
    await filled(r, r.user.id);
    expect(site.state).toMatchObject({ verified: true, signIns: 2, resends: 0, creates: 0 });
    await r.finish();
  }, 90_000);

  it("presses the site's resend once when the old link has expired, and uses the new email", async () => {
    const site = employer({ mustVerify: true, canResend: true, linkExpires: true });
    const r = await olderAccount(site, () => [
      { uid: 1, date: new Date(Date.now() - 3 * DAY), path: "old" },
      ...(site.state.resends > 0 ? [{ uid: 2, date: new Date(), path: "new" }] : []),
    ]);
    await filled(r, r.user.id);
    expect(site.state).toMatchObject({ verified: true, signIns: 2, resends: 1 });
    expect(r.lines.join("")).toContain('"event":"workday.resend"');
    expect(r.lines.join("")).not.toContain("activate/");
    await r.finish();
  }, 90_000);

  it("presses resend once when there is no email at all", async () => {
    const site = employer({ mustVerify: true, canResend: true });
    const r = await olderAccount(site, () => (site.state.resends > 0 ? [{ uid: 2, date: new Date(), path: "new" }] : []));
    await filled(r, r.user.id);
    expect(site.state).toMatchObject({ verified: true, signIns: 2, resends: 1 });
    await r.finish();
  }, 90_000);
});
