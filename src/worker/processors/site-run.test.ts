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
import { saveMailConnection } from "@/db/mail-connections";
import { getRunReport } from "@/db/run-reports";
import { getRunTimeline } from "@/db/run-timeline";
import { getSiteAccountPrompt } from "@/db/site-accounts";
import { getWorkdayAccount, readWorkdayPassword } from "@/db/workday-accounts";
import { buildDiagnosticsBundle, filterLogLines } from "@/lib/diagnostics-bundle";
import { parseEeoKey } from "@/lib/eeo-crypto";
import { approveSiteChoice } from "@/lib/site-approval";
import { loadVaultKeyring } from "@/lib/workday-crypto";
import { sendRunSignal } from "@/queue/enqueue";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import { createGenericFiller } from "../automation/generic-filler";
import * as pages from "../automation/site/fixtures";
import type { PageLike } from "../automation/types";
import type { DockerClient } from "../docker/client";
import { loadWorkerEnv } from "../env";
import type { MailConnect } from "../mail/lookup";
import { processApplicationRun, type RunDeps } from "./application-run";
import { createRunMail } from "./mail-verification";

/**
 * Account flows on other job sites: real processor, real generic filler, real Chrome, imitation pages. No network: every
 * request is answered below. Skipped where no Chrome is installed (set CHROME_PATH).
 */
const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p !== undefined && existsSync(p));
const PORT = 7750 + Math.floor(Math.random() * 200);
const keyring = loadVaultKeyring({ VAULT_ENCRYPTION_KEY: "a".repeat(64) })!;

let redisProc: ChildProcess;
let redis: Redis;
let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
let browser: Browser;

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

interface Site {
  host: string;
  job: string;
  state: { account: { email: string; password: string } | null; signedIn: boolean; creates: number; signIns: number; emails: string[]; code: string | null };
  serve: (context: Awaited<ReturnType<Browser["newContext"]>>) => Promise<void>;
}

type Reply = { body: string } | null;

function site(host: string, jobPath: string, answer: (path: string, post: URLSearchParams | null, state: Site["state"]) => Reply): Site {
  const state: Site["state"] = { account: null, signedIn: false, creates: 0, signIns: 0, emails: [], code: null };
  return {
    host, job: `https://${host}${jobPath}`, state,
    serve: async (context) => {
      await context.route("**/*", async (route) => {
        const url = new URL(route.request().url());
        if (url.hostname !== host) return route.abort();
        const post = route.request().method() === "POST" ? new URLSearchParams(route.request().postData() ?? "") : null;
        const posting = pages.page(`<h1>Engineer</h1><p>${"Build things. ".repeat(20)}</p><a href="https://${host}/apply">Apply</a>`);
        await route.fulfill({ contentType: "text/html", body: answer(url.pathname, post, state)?.body ?? posting });
      });
    },
  };
}

/** A company's own site: sign-in first, with a link to register. */
const generic = (html = pages.GENERIC_CREATE) =>
  site("careers.acme.com", "/job/1", (path, post, state) => {
    if (path === "/apply") return { body: state.signedIn ? pages.APPLICATION : pages.GENERIC_SIGN_IN };
    if (path === "/register") {
      if (!post) return { body: html };
      state.creates += 1;
      state.account = { email: post.get("email")!, password: post.get("password")! };
      return { body: pages.page("<p>Account created.</p>") };
    }
    if (path === "/signin" && post) {
      state.signIns += 1;
      state.signedIn = post.get("email") === state.account?.email && post.get("password") === state.account?.password;
      return { body: state.signedIn ? pages.APPLICATION : pages.GENERIC_SIGN_IN.replace("<h1>", '<div role="alert">Wrong</div><h1>') };
    }
    return null;
  });

const ORACLE = "eeho.fa.us2.oraclecloud.com";
const BASE = "/hcmUI/CandidateExperience/en/sites/CX_1";
const oracle = () =>
  site(ORACLE, `${BASE}/job/1`, (path, post, state) => {
    if (path === "/apply") return { body: `<script>location.replace("${BASE}/email")</script>` };
    if (path === `${BASE}/email`) return { body: pages.ORACLE_IDENTIFY };
    if (path === `${BASE}/identify` && post) {
      state.emails.push(post.get("primary-email")!);
      return { body: pages.ORACLE_CODE };
    }
    if (path === `${BASE}/code` && post) {
      state.code = post.get("code");
      return { body: pages.APPLICATION };
    }
    return null;
  });

const icims = () =>
  site("careers-acme.icims.com", "/jobs/12/job", (path, post, state) => {
    if (path === "/apply") return { body: `<script>location.replace("/jobs/12/login")</script>` };
    if (path === "/jobs/12/login") {
      if (!post) return { body: pages.ICIMS_IDENTIFY };
      state.emails.push(post.get("email")!);
      return { body: pages.ICIMS_CREATE };
    }
    if (path === "/jobs/12/register" && post) {
      state.creates += 1;
      state.account = { email: post.get("email")!, password: post.get("password")! };
      return { body: pages.APPLICATION };
    }
    return null;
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

async function start(target: Site, opts: { autoAcknowledge?: boolean; inbox?: { connect: MailConnect }; vault?: boolean; as?: { userId: string; candidateProfileId: string } } = {}) {
  const seeded = await seedApplication(db, { jobUrl: target.job, ...(opts.as ? { ...opts.as, jobUrlNormalized: `${target.job}#2` } : {}) });
  await db.update(candidateProfiles).set({ commonAnswers: { autoAcknowledge: opts.autoAcknowledge ?? true } as never }).where(eq(candidateProfiles.id, seeded.profile.id));
  if (opts.inbox) await saveMailConnection(db, seeded.user.id, { address: seeded.user.email, appPassword: "qzjxkvwpqzjxkvwp" }, keyring);
  const context = await browser.newContext();
  await target.serve(context);
  const page = await context.newPage();
  const lines: string[] = [];
  const env = loadWorkerEnv({
    DATABASE_URL: "postgres://x", REDIS_URL: `redis://127.0.0.1:${PORT}`, RUNNER_SECRET_KEY: "k".repeat(32),
    HUMAN_WAIT_TIMEOUT_MS: "30000", RUN_TIMEOUT_MS: "90000", MAX_ACTIVE_RUNS: "1000", MAX_RUNNERS: "1000",
  } as never);
  const eeoKey = { current: parseEeoKey("c".repeat(64)), previous: [] };
  const deps: RunDeps = {
    db, redis, createBlockingRedis: () => new Redis(`redis://127.0.0.1:${PORT}`, { maxRetriesPerRequest: null }),
    docker, env, seccompProfileJson: "{}", loadResume: async () => null, active: new Map(),
    filler: createGenericFiller({ settlePauseMs: 50, settleIdleMs: 1000, formWaitMs: 2000, pollMs: 100, lateFrameWaitMs: 100 }),
    connectBrowser: async () => ({ page: async () => page as unknown as PageLike, close: async () => {} }),
    log: pino({ level: "trace" }, new Writable({ write: (chunk, _e, done) => { lines.push(String(chunk)); done(); } })),
    vaultKeyring: () => (opts.vault === false ? null : keyring), eeoKeyring: () => eeoKey, preflight: async () => ({ ok: true }),
  };
  if (opts.inbox) deps.mail = createRunMail({ db, connect: opts.inbox.connect, log: deps.log, keyring: () => keyring, timeoutMs: 20_000, pollMs: 100 });
  const done = processApplicationRun({ data: { applicationId: seeded.app.id, attempt: 0 } } as never, undefined, deps);
  const row = async () => (await db.select().from(applications).where(eq(applications.id, seeded.app.id)))[0]!;
  const waitFor = async (reason: string, count: number) => {
    for (let i = 0; i < 300; i++) {
      const events = await db.select().from(applicationEvents).where(eq(applicationEvents.applicationId, seeded.app.id));
      const r = await row();
      if (r.status === "AWAITING_HUMAN" && events.filter((e) => e.toStatus === "AWAITING_HUMAN" && e.fromStatus !== "AWAITING_HUMAN").length === count) {
        expect(r.humanActionReason, (await getOwnedLiveSummary(db, r.userId, r.id))?.humanActionDetail ?? "").toBe(reason);
        return (await getOwnedLiveSummary(db, r.userId, r.id))?.humanActionDetail ?? "";
      }
      if (r.status === "FAILED") throw new Error(`run failed: ${r.failureReason}`);
      await new Promise((res) => setTimeout(res, 100));
    }
    throw new Error(`never waited for ${reason}; now ${JSON.stringify(await row())} ${lines.join("").slice(-3000)}`);
  };
  const prompt = () => getSiteAccountPrompt(db, seeded.app.userId, seeded.app.id);
  const tap = () => approveSiteChoice(db, redis, { userId: seeded.app.userId, applicationId: seeded.app.id, choice: "CREATE_ACCOUNT", keyring });
  const signal = (kind: "RESUME" | "CANCEL") => sendRunSignal(redis, seeded.app.id, { kind, attempt: 0, actor: "USER", userId: seeded.app.userId, at: new Date().toISOString() });
  const finish = async () => {
    await signal("CANCEL");
    await done;
    await context.close();
  };
  /** Nothing anywhere holds `secret`. */
  const nowhere = async (secret: string) => {
    const tables = await db.execute(sql`select tablename from pg_tables where schemaname = 'public'`);
    const dump: unknown[] = [];
    for (const t of tables.rows as Array<{ tablename: string }>) dump.push((await db.execute(sql.raw(`select * from "${t.tablename}"`))).rows);
    const logs = lines.join("");
    const diagnostics = buildDiagnosticsBundle({
      applicationId: seeded.app.id, generatedAt: new Date(), build: "t", status: "FAILED", attempt: 0, failureCode: null, failureReason: null,
      createdAt: new Date(), updatedAt: new Date(), events: [], counts: null, fields: [], logLines: filterLogLines(logs, seeded.app.id),
    });
    const report = await getRunReport(db, seeded.app.userId, seeded.app.id, eeoKey);
    const timeline = await getRunTimeline(db, seeded.app.userId, seeded.app.id);
    for (const [where, text] of Object.entries({ database: JSON.stringify(dump), report: JSON.stringify(report), timeline: JSON.stringify(timeline), logs, diagnostics })) {
      expect(text.includes(secret), where).toBe(false);
    }
  };
  return { ...seeded, lines, waitFor, prompt, tap, signal, finish, nowhere, row, page };
}

const accountsOf = (userId: string) => db.select().from(workdayAccounts).where(eq(workdayAccounts.userId, userId));

describe.skipIf(!executablePath)("a run at another site's account wall", () => {
  it("plain site: nothing until the tap, then creates, signs in and fills; the password appears nowhere", async () => {
    const target = generic();
    const r = await start(target);
    expect(await r.waitFor("LOGIN_REQUIRED", 1)).toMatch(/needs an account/);
    expect(await r.prompt()).toMatchObject({ host: target.host, system: "generic", account: null });
    expect(target.state.creates).toBe(0);
    expect(await accountsOf(r.user.id)).toEqual([]);

    expect(await r.tap()).toEqual({ ok: true });
    expect(await r.waitFor("LOGIN_REQUIRED", 2)).toMatch(/Check your email/);
    expect(target.state.creates).toBe(1);
    const account = (await getWorkdayAccount(db, r.user.id, target.host))!;
    expect(account).toMatchObject({ status: "PENDING_VERIFICATION", company: "Acme", email: r.user.email });
    const password = (await readWorkdayPassword(db, r.user.id, account.id, keyring))!;
    expect(target.state.account).toEqual({ email: r.user.email, password });

    // The user's "verified", with the site back at its sign-in page.
    await r.page.goto(`https://${target.host}/apply`);
    await r.signal("RESUME");
    await r.waitFor("FINAL_REVIEW", 3);
    expect(target.state.signIns).toBe(1);
    expect((await getWorkdayAccount(db, r.user.id, target.host))!.status).toBe("ACTIVE");
    expect(r.lines.join("")).toContain("account.sign_in");
    await r.finish();
    await r.nowhere(password);
  }, 90_000);

  it("without the terms permission the button is the user's, and says so", async () => {
    const target = generic();
    const r = await start(target, { autoAcknowledge: false });
    await r.waitFor("LOGIN_REQUIRED", 1);
    await r.tap();
    expect(await r.waitFor("LOGIN_REQUIRED", 2)).toMatch(/^Almost done: /);
    expect(target.state.creates).toBe(0);
    await r.finish();
  }, 90_000);

  it("a form it can't read gets no card and nothing saved", async () => {
    const target = site("careers.acme.com", "/job/1", (path) =>
      path === "/apply" ? { body: pages.GENERIC_SIGN_IN.replace('<a href="/register">Create an account</a>', "") } : null);
    const r = await start(target);
    await r.waitFor("LOGIN_REQUIRED", 1);
    expect(await r.prompt()).toBeNull();
    expect((await r.tap()).ok).toBe(false);
    expect(await accountsOf(r.user.id)).toEqual([]);
    await r.finish();
  }, 90_000);

  it("without a vault key behaves as before", async () => {
    const target = generic();
    const r = await start(target, { vault: false });
    await r.waitFor("LOGIN_REQUIRED", 1);
    expect(await r.prompt()).toBeNull();
    await r.finish();
  }, 90_000);

  it("Oracle: types the email only after the tap, then the emailed code under the inbox rules; no password is kept", async () => {
    const target = oracle();
    const connect: MailConnect = async () => ({
      search: async () => [1],
      heads: async () => [{
        uid: 1, date: new Date(), fromName: "Acme", fromAddress: "careers@oraclecloud.com", fromCount: 1, subject: "Acme: your code",
        authResults: "mx.google.com; dkim=pass header.i=@oraclecloud.com; dmarc=pass header.from=oraclecloud.com",
      }],
      body: async () => ({ text: "Your Acme application verification code is 493817.", html: "" }),
      close: async () => {},
    });
    const r = await start(target, { inbox: { connect } });
    expect(await r.waitFor("LOGIN_REQUIRED", 1)).toMatch(/asks for your email/);
    expect(target.state.emails).toEqual([]);
    expect(await r.tap()).toEqual({ ok: true });
    await r.waitFor("FINAL_REVIEW", 3);
    expect(target.state.emails).toEqual([r.user.email]);
    expect(target.state.code).toBe("493817");
    expect(await accountsOf(r.user.id)).toEqual([]);
    await r.finish();
    await r.nowhere("493817");
  }, 90_000);

  it("iCIMS: email step, then a password account sized to the box, then the form", async () => {
    const target = icims();
    const r = await start(target);
    expect(await r.waitFor("LOGIN_REQUIRED", 1)).toMatch(/asks for your email/);
    expect(target.state.emails).toEqual([]);
    await r.tap();
    await r.waitFor("FINAL_REVIEW", 2);
    expect(target.state.emails).toEqual([r.user.email]);
    expect(target.state.creates).toBe(1);
    expect(target.state.account!.password).toHaveLength(16);
    expect((await getWorkdayAccount(db, r.user.id, target.host))).toMatchObject({ status: "ACTIVE" });
    await r.finish();
    await r.nowhere(target.state.account!.password);
  }, 90_000);

  it("a saved account signs in at the next job there with no tap, and a second account is never made", async () => {
    const target = generic();
    const first = await start(target);
    await first.waitFor("LOGIN_REQUIRED", 1);
    await first.tap();
    await first.waitFor("LOGIN_REQUIRED", 2);
    await first.page.goto(`https://${target.host}/apply`);
    await first.signal("RESUME");
    await first.waitFor("FINAL_REVIEW", 3);
    await first.finish();
    const { user } = first;
    const [row] = await accountsOf(user.id);

    target.state.signedIn = false;
    const next = await start(target, { as: { userId: user.id, candidateProfileId: first.profile.id } });
    await next.waitFor("FINAL_REVIEW", 1);
    expect(target.state.creates).toBe(1);
    expect(target.state.signIns).toBe(2);
    expect(await accountsOf(user.id)).toMatchObject([{ id: row!.id, status: "ACTIVE" }]);
    await next.finish();
  }, 90_000);

  it("Oracle: resuming without the tap never types the email", async () => {
    const target = oracle();
    const r = await start(target);
    await r.waitFor("LOGIN_REQUIRED", 1);
    await r.signal("RESUME");
    await r.waitFor("LOGIN_REQUIRED", 2);
    expect(target.state.emails).toEqual([]);
    expect(await r.prompt()).toBeNull();
    await r.finish();
  }, 90_000);
});
