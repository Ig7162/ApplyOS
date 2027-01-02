// src/db/schema.ts
import { relations, sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { LetterContent, LetterLint } from "../domain/cover-letter";
import type { SnapshotNode } from "../domain/failure-snapshot";
import type { FormCopyField } from "../domain/form-copy";
import type { FormFailure } from "../domain/form-copy-lists";
import type { WaitingFor } from "../domain/auto-return";
import type { OutcomeStage } from "../domain/outcomes";
import type { OvernightSource } from "../domain/overnight";
import type { ProofResult } from "../domain/proof";
import type { OutcomeCode, SiteOutcome } from "../domain/site-readiness";
import type { SkillPlanStatus, StoredPlan } from "../domain/skill-plan";
import { WORKDAY_ACCOUNT_STATUSES } from "../domain/workday-account";
import {
  EEO_ALL_DECLINE,
  type ApplicationPreferences,
  type CommonAnswers,
  type EeoDefaults,
  type EeoEnvelope,
  type EventMetadata,
  type JobCriteria,
  type ResumeData,
  type PermissionGrants,
  type SetupFacts,
} from "./types";
import type { GateSnapshot } from "@/domain/auto-submit-gate";
import type { ReportCounts } from "@/domain/fill-report";
import type { JobSignals } from "@/domain/job-signals";
import type { ResumeFacts } from "@/domain/resume-facts";
import type { StepCounts, StepKind } from "@/domain/run-timeline";
import type { LintReport } from "@/domain/resume-lint";
import type { XrayQuestion } from "@/domain/xray";
import type { TailoredResume } from "@/domain/resume-tailor";
import type { PreparedEnvelope } from "@/lib/prepared-crypto";
import type { ReportEnvelope, StoredReportEntries } from "@/lib/report-crypto";
import type { VaultEnvelope } from "@/lib/workday-crypto";
import type { ConsentEnvelope } from "@/lib/consent-crypto";

/* -------------------------------------------------------------------------- */
/* Enums                                                                      */
/* -------------------------------------------------------------------------- */

export const applicationStatus = pgEnum("application_status", [
  "QUEUED",
  "RUNNING",
  "AWAITING_HUMAN",
  "SUBMITTED",
  "FAILED",
]);

/** Why a run is parked in AWAITING_HUMAN. */
export const humanActionReason = pgEnum("human_action_reason", [
  "CAPTCHA",
  "LOGIN_REQUIRED",
  "FINAL_REVIEW",
  "UNKNOWN_FIELD",
  "WORKDAY_ACCOUNT",
]);

export const statusActor = pgEnum("status_actor", ["SYSTEM", "WORKER", "USER"]);

/** VIEW = watch only; CONTROL = may send mouse/keyboard (only honored while AWAITING_HUMAN). */
export const liveViewScope = pgEnum("live_view_scope", ["VIEW", "CONTROL"]);

export const outreachChannel = pgEnum("outreach_channel", ["EMAIL", "LINKEDIN"]);

/**
 * SENDING is a worker-held claim between APPROVED and SENT so a message can never be sent twice.
 * LinkedIn is draft-only and never enters SENDING (enforced in the domain and by a CHECK).
 */
export const outreachStatus = pgEnum("outreach_status", [
  "DRAFT",
  "APPROVED",
  "SENDING",
  "SENT",
  "REJECTED",
  "FAILED",
]);

/** Where a job list comes from. WORKDAY slugs are `tenant/wdN/site`. */
export const jobSourceAts = pgEnum("job_source_ats", ["GREENHOUSE", "LEVER", "ASHBY", "WORKDAY", "SIMPLIFY", "THEIRSTACK", "GITHUB"]);

export const jobMatchStatus = pgEnum("job_match_status", ["NEW", "SAVED", "DISMISSED", "QUEUED"]);

/* -------------------------------------------------------------------------- */
/* Shared column helpers                                                      */
/* -------------------------------------------------------------------------- */

const id = () => uuid("id").primaryKey().defaultRandom();

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

const tstz = (name: string) => timestamp(name, { withTimezone: true });

/* -------------------------------------------------------------------------- */
/* users                                                                      */
/* -------------------------------------------------------------------------- */

export const users = pgTable(
  "users",
  {
    id: id(),
    email: text("email").notNull(),
    name: text("name"),
    imageUrl: text("image_url"),
    emailVerified: boolean("email_verified").notNull().default(false),
    /** When the account agreed to the terms and privacy notice, and which wording. Null on accounts made before that. */
    termsAcceptedAt: tstz("terms_accepted_at"),
    termsVersion: text("terms_version"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("users_email_lower_uq").on(sql`lower(${t.email})`),
    check("users_terms_ck", sql`(${t.termsAcceptedAt} IS NULL) = (${t.termsVersion} IS NULL)`),
  ],
);

/* -------------------------------------------------------------------------- */
/* Better Auth tables (sessions, accounts, verifications)                     */
/* Property names must match Better Auth's field names; see src/lib/auth-factory.ts for the model mapping. */
/* -------------------------------------------------------------------------- */

export const sessions = pgTable(
  "sessions",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    token: text("token").notNull(),
    expiresAt: tstz("expires_at").notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("sessions_token_uq").on(t.token), index("sessions_user_idx").on(t.userId)],
);

export const accounts = pgTable(
  "accounts",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: tstz("access_token_expires_at"),
    refreshTokenExpiresAt: tstz("refresh_token_expires_at"),
    scope: text("scope"),
    /** Password hash for the email+password provider (scrypt, managed by Better Auth). */
    password: text("password"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("accounts_user_idx").on(t.userId),
    uniqueIndex("accounts_provider_account_uq").on(t.providerId, t.accountId),
  ],
);

export const verifications = pgTable(
  "verifications",
  {
    id: id(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: tstz("expires_at").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("verifications_identifier_idx").on(t.identifier)],
);

/* -------------------------------------------------------------------------- */
/* candidate_profiles                                                         */
/* -------------------------------------------------------------------------- */

export const candidateProfiles = pgTable(
  "candidate_profiles",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    label: text("label").notNull().default("Default"),
    isDefault: boolean("is_default").notNull().default(false),

    /** Structured resume. Validate with resumeDataSchema before writing. */
    resumeData: jsonb("resume_data").$type<ResumeData>().notNull(),
    /**
     * EEO answers. Sensitive: never log, never select by default. All DECLINE until the user consents.
     * With real answers it is an AES-256-GCM envelope; read and write it only through src/db/eeo-storage.ts.
     */
    eeoDefaults: jsonb("eeo_defaults")
      .$type<EeoDefaults | EeoEnvelope>()
      .notNull()
      .default(sql.raw(`'${JSON.stringify(EEO_ALL_DECLINE)}'::jsonb`)),
    /** Non-EEO screening answers (work authorization, salary, notice period...). */
    preferences: jsonb("preferences").$type<ApplicationPreferences>().notNull().default(sql`'{}'::jsonb`),

    /** Common screening answers (sponsorship, state, referral source, pronouns). Validate with commonAnswersSchema. */
    commonAnswers: jsonb("common_answers").$type<CommonAnswers>().notNull().default(sql`'{}'::jsonb`),

    /** Object-storage key of the uploaded base resume (never a public URL). */
    baseResumeKey: text("base_resume_key"),

    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("candidate_profiles_user_idx").on(t.userId),
    // At most one default profile per user.
    uniqueIndex("candidate_profiles_one_default_per_user_uq").on(t.userId).where(sql`${t.isDefault}`),
  ],
);

/* -------------------------------------------------------------------------- */
/* applications                                                               */
/* -------------------------------------------------------------------------- */

export const applications = pgTable(
  "applications",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // RESTRICT: submitted history must keep the profile snapshot it was sent with.
    candidateProfileId: uuid("candidate_profile_id")
      .notNull()
      .references(() => candidateProfiles.id, { onDelete: "restrict" }),

    jobUrl: text("job_url").notNull(),
    /** Normalized form of jobUrl (lowercase host, tracking params stripped) used for de-duplication. */
    jobUrlNormalized: text("job_url_normalized").notNull(),
    company: text("company").notNull(),
    role: text("role").notNull(),
    location: text("location"),
    /** greenhouse | lever | workday | ashby | ... (free text on purpose). */
    atsProvider: text("ats_provider"),

    /** Object-storage key of the tailored resume; hand out signed URLs, never the raw key. */
    tailoredResumeUrl: text("tailored_resume_url"),

    status: applicationStatus("status").notNull().default("QUEUED"),
    humanActionReason: humanActionReason("human_action_reason"),

    // Queue + runner bookkeeping
    bullmqJobId: text("bullmq_job_id"),
    attemptCount: integer("attempt_count").notNull().default(0),
    containerId: text("container_id"),
    runnerHost: text("runner_host"),
    /** websockify port of the live-view session; only set while RUNNING / AWAITING_HUMAN. */
    vncWsPort: integer("vnc_ws_port"),
    /** sha256 of the short-lived live-view token. The raw token is never stored. */
    vncTokenHash: text("vnc_token_hash"),
    vncTokenScope: liveViewScope("vnc_token_scope"),
    vncTokenExpiresAt: tstz("vnc_token_expires_at"),

    failureCode: text("failure_code"),
    failureReason: text("failure_reason"),

    queuedAt: tstz("queued_at").notNull().defaultNow(),
    /** "Do it now" on the paste box: claimed before other queued work (domain/fast-lane.ts). */
    fastLane: boolean("fast_lane").notNull().default(false),
    /** The user chose "Run anyway" on a job held as not ready. */
    runAnyway: boolean("run_anyway").notNull().default(false),
    /** The user's own note and tags (domain/notes.ts). */
    note: text("note"),
    tags: text("tags").array().notNull().default(sql`'{}'::text[]`),
    /** The resume the user picked for this job: "main", a base_resumes id, or null for the automatic pick. */
    resumeChoice: text("resume_choice"),
    /** "Queued for tonight": the run is only claimed inside the user's overnight window, once released for that night. */
    overnightHold: boolean("overnight_hold").notNull().default(false),
    /** The night (overnight_runs.night) it was last released for. */
    overnightNight: text("overnight_night"),
    /** Queued again by itself because everything it asked for was answered (domain/auto-return.ts). */
    autoReturn: boolean("auto_return").notNull().default(false),
    /** Until then the returned run goes just behind fast lane. */
    returnUrgentUntil: tstz("return_urgent_until"),
    /** The one "Ready to submit" push for returned runs was sent. */
    readyPushedAt: tstz("ready_pushed_at"),
    /** "Looks good" on the saved form: it is filled again and held for Submit, which stays the user's (db/approve.ts). */
    approvedAt: tstz("approved_at"),
    /** The last time the user looked at or worked on a saved application; restarts its archive clock (domain/archive.ts). */
    userActiveAt: tstz("user_active_at"),
    startedAt: tstz("started_at"),
    awaitingHumanSince: tstz("awaiting_human_since"),
    submittedAt: tstz("submitted_at"),
    failedAt: tstz("failed_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("applications_user_job_uq").on(t.userId, t.jobUrlNormalized),
    uniqueIndex("applications_bullmq_job_uq").on(t.bullmqJobId).where(sql`${t.bullmqJobId} is not null`),
    index("applications_user_status_idx").on(t.userId, t.status, t.createdAt.desc()),
    index("applications_status_idx").on(t.status),
    index("applications_profile_idx").on(t.candidateProfileId),
    // DB-level guard against handing one port on one host to two live sessions.
    uniqueIndex("applications_active_vnc_port_uq")
      .on(t.runnerHost, t.vncWsPort)
      .where(sql`${t.vncWsPort} is not null and ${t.status} in ('RUNNING','AWAITING_HUMAN')`),
    check("applications_note_length", sql`${t.note} is null or length(${t.note}) <= 2000`),
    check("applications_tags_count", sql`cardinality(${t.tags}) <= 8`),
    check("applications_vnc_port_range", sql`${t.vncWsPort} is null or ${t.vncWsPort} between 1024 and 65535`),
    check("applications_submitted_requires_ts", sql`${t.status} <> 'SUBMITTED' or ${t.submittedAt} is not null`),
    check("applications_failed_requires_reason", sql`${t.status} <> 'FAILED' or ${t.failureReason} is not null`),
    check(
      "applications_awaiting_requires_reason",
      sql`${t.status} <> 'AWAITING_HUMAN' or ${t.humanActionReason} is not null`,
    ),
    check(
      "applications_vnc_only_while_live",
      sql`${t.status} in ('RUNNING','AWAITING_HUMAN') or (${t.vncWsPort} is null and ${t.vncTokenHash} is null and ${t.vncTokenScope} is null and ${t.vncTokenExpiresAt} is null)`,
    ),
    // Token hash, scope and expiry are set and cleared together.
    check(
      "applications_vnc_token_consistent",
      sql`(${t.vncTokenHash} is null) = (${t.vncTokenScope} is null) and (${t.vncTokenHash} is null) = (${t.vncTokenExpiresAt} is null)`,
    ),
  ],
);

/* -------------------------------------------------------------------------- */
/* application_events (audit log of status transitions)                       */
/* -------------------------------------------------------------------------- */

export const applicationEvents = pgTable(
  "application_events",
  {
    id: id(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    fromStatus: applicationStatus("from_status"),
    toStatus: applicationStatus("to_status").notNull(),
    actor: statusActor("actor").notNull(),
    message: text("message"),
    metadata: jsonb("metadata").$type<EventMetadata>().notNull().default(sql`'{}'::jsonb`),
    createdAt: createdAt(),
  },
  (t) => [index("application_events_app_created_idx").on(t.applicationId, t.createdAt)],
);

/* -------------------------------------------------------------------------- */
/* run_reports                                                                */
/* -------------------------------------------------------------------------- */

/** What one run attempt filled, for the review screen. `entries` holds personal data: see src/db/run-reports.ts. */
export const runReports = pgTable(
  "run_reports",
  {
    id: id(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    attempt: integer("attempt").notNull(),
    /** AES-256-GCM envelope of the entries, or (no key) a plain array with every value removed. */
    entries: jsonb("entries").$type<StoredReportEntries>().notNull(),
    /** Counts only (no personal data), so lists need no decryption. */
    counts: jsonb("counts").$type<ReportCounts>().notNull(),
    /** The answers as the user last looked at them in this attempt, same envelope. Null = never looked, or no key. */
    seen: jsonb("seen").$type<ReportEnvelope>(),
    seenAt: timestamp("seen_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("run_reports_app_attempt_uq").on(t.applicationId, t.attempt),
    index("run_reports_created_idx").on(t.createdAt),
  ],
);

/* -------------------------------------------------------------------------- */
/* form_proofs                                                                */
/* -------------------------------------------------------------------------- */

/**
 * "Proof before Ready" (domain/proof.ts): the last check of a filled form. Counts and scrubbed labels only, never a
 * value. One row per application; it counts only while `attempt` is the application's current one.
 */
export const formProofs = pgTable("form_proofs", {
  applicationId: uuid("application_id")
    .primaryKey()
    .references(() => applications.id, { onDelete: "cascade" }),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  attempt: integer("attempt").notNull(),
  proven: boolean("proven").notNull(),
  result: jsonb("result").$type<ProofResult>().notNull(),
  /** How many pictures of the form are stored for this proof (lib/storage.ts). */
  pictures: integer("pictures").notNull().default(0),
  createdAt: createdAt(),
});

/* -------------------------------------------------------------------------- */
/* learned_answers                                                            */
/* -------------------------------------------------------------------------- */

/** Answers the user typed on a live form, reused on later applications. Personal data: never log values. */
export const learnedAnswers = pgTable(
  "learned_answers",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** The question as the form worded it (display only). */
    label: text("label").notNull(),
    /** normalizeLabel(label): what a later form is matched on. */
    labelKey: text("label_key").notNull(),
    kind: text("kind").notNull(),
    answer: jsonb("answer").$type<{ values: string[] }>().notNull(),
    optionsSeen: jsonb("options_seen").$type<string[]>(),
    sourceApplicationId: uuid("source_application_id").references(() => applications.id, { onDelete: "set null" }),
    timesUsed: integer("times_used").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("learned_answers_user_label_kind_uq").on(t.userId, t.labelKey, t.kind)],
);

/** "This is wrong": the user's correction of one question (domain/corrections.ts). */
export const answerCorrections = pgTable(
  "answer_corrections",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** The question, scrubbed of links, emails and phones (display only). */
    label: text("label").notNull(),
    labelKey: text("label_key").notNull(),
    kind: text("kind").notNull(),
    effect: text("effect").$type<"ANSWER" | "ASK" | "BLANK">().notNull(),
    reason: text("reason").$type<"OUT_OF_DATE" | "MISREAD" | "WRONG_CHOICE" | "UNTRUE">().notNull(),
    /** Which route gave the wrong answer: a code such as "rule:school" or "ai", never a value. */
    route: text("route").notNull(),
    optionsHash: text("options_hash"),
    /** AES-256-GCM with the report key ring (lib/correction-crypto.ts). ANSWER only. */
    answer: jsonb("answer").$type<PreparedEnvelope>(),
    ats: text("ats").notNull(),
    host: text("host").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("answer_corrections_user_label_kind_uq").on(t.userId, t.labelKey, t.kind), index("answer_corrections_updated_idx").on(t.updatedAt)],
);

/* -------------------------------------------------------------------------- */
/* setup answers and question bank                                            */
/* -------------------------------------------------------------------------- */

/** /setup: facts kept apart from the profile, permission dates, and a counter for writes into the profile. */
export const setupAnswers = pgTable("setup_answers", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  /** setupFactsSchema. */
  facts: jsonb("facts").$type<SetupFacts>().notNull().default(sql`'{}'::jsonb`),
  /** AES-256-GCM envelope of setupPrivateSchema (lib/setup-crypto.ts). */
  sealed: jsonb("sealed").$type<{ v: 1; kid: string; iv: string; ct: string; tag: string }>(),
  /** permissionGrantsSchema. */
  grants: jsonb("grants").$type<PermissionGrants>().notNull().default(sql`'{}'::jsonb`),
  /** Bumped whenever /setup writes into the profile, so a stale profile form cannot overwrite it. */
  profileVersion: integer("profile_version").notNull().default(0),
  updatedAt: updatedAt(),
});

/** Questions seen on the user's runs: page wording only, never an answer (domain/question-bank.ts). */
export const questionBank = pgTable(
  "question_bank",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    labelKey: text("label_key").notNull(),
    kind: text("kind").notNull(),
    options: jsonb("options").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    ats: text("ats").notNull(),
    host: text("host").notNull(),
    timesSeen: integer("times_seen").notNull().default(1),
    outcome: text("outcome").$type<"rule" | "learned" | "ai" | "you" | "unanswered">().notNull(),
    catalogId: text("catalog_id"),
    intent: text("intent"),
    /** The user said "this isn't the same question": never linked again. */
    notSame: boolean("not_same").notNull().default(false),
    firstSeenAt: createdAt(),
    lastSeenAt: tstz("last_seen_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("question_bank_user_question_uq").on(t.userId, t.labelKey, t.kind, t.host),
    index("question_bank_seen_idx").on(t.lastSeenAt),
  ],
);

/* -------------------------------------------------------------------------- */
/* outreach_drafts                                                            */
/* -------------------------------------------------------------------------- */

/*
 * Approval is bound to a content version: every edit of subject, message or recipient bumps
 * content_version, and an edit while APPROVED drops the draft back to DRAFT. The approval_gate CHECK
 * guarantees approved_version = content_version for APPROVED/SENDING/SENT, so what is sent is
 * exactly what the user approved.
 *
 * CHECKs that mention 'SENDING' compare status::text. A literal for a value added by
 * ALTER TYPE ... ADD VALUE cannot be used in the same transaction that adds it, and drizzle runs
 * pending migrations in one transaction.
 */
export const outreachDrafts = pgTable(
  "outreach_drafts",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id").references(() => applications.id, { onDelete: "set null" }),

    recruiterName: text("recruiter_name").notNull(),
    recruiterEmail: text("recruiter_email"),
    recruiterLinkedinUrl: text("recruiter_linkedin_url"),
    channel: outreachChannel("channel").notNull(),
    subject: text("subject"),

    /** Model output, kept immutable. */
    generatedMessage: text("generated_message").notNull(),
    /** The user's edited version, if any. Send this when present. */
    editedMessage: text("edited_message"),
    /** Bumped on every content edit (subject, message, recipient). Approval is bound to a version. */
    contentVersion: integer("content_version").notNull().default(1),

    status: outreachStatus("status").notNull().default("DRAFT"),
    approvedAt: tstz("approved_at"),
    /** The content_version the user approved. Equals content_version while APPROVED/SENDING/SENT. */
    approvedVersion: integer("approved_version"),
    /** Set only while SENDING (worker claim time). */
    sendingStartedAt: tstz("sending_started_at"),
    sentAt: tstz("sent_at"),
    failureReason: text("failure_reason"),

    model: text("model"),
    promptVersion: text("prompt_version"),

    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("outreach_drafts_user_status_idx").on(t.userId, t.status),
    index("outreach_drafts_status_idx").on(t.status),
    index("outreach_drafts_application_idx").on(t.applicationId),
    check(
      "outreach_drafts_has_contact",
      sql`${t.recruiterEmail} is not null or ${t.recruiterLinkedinUrl} is not null`,
    ),
    check(
      "outreach_drafts_channel_matches_contact",
      sql`(${t.channel} <> 'EMAIL' or ${t.recruiterEmail} is not null) and (${t.channel} <> 'LINKEDIN' or ${t.recruiterLinkedinUrl} is not null)`,
    ),
    check("outreach_drafts_content_version_positive", sql`${t.contentVersion} >= 1`),
    // Human-approval gate enforced in the database: nothing is APPROVED, SENDING or SENT without a
    // recorded approval of the exact content version that is about to go out.
    check(
      "outreach_drafts_approval_gate",
      sql`${t.status}::text not in ('APPROVED','SENDING','SENT') or (${t.approvedAt} is not null and ${t.approvedVersion} = ${t.contentVersion})`,
    ),
    check("outreach_drafts_approval_paired", sql`(${t.approvedAt} is null) = (${t.approvedVersion} is null)`),
    check(
      "outreach_drafts_unapproved_states",
      sql`${t.status}::text not in ('DRAFT','REJECTED') or ${t.approvedAt} is null`,
    ),
    check("outreach_drafts_sending_requires_ts", sql`(${t.status}::text = 'SENDING') = (${t.sendingStartedAt} is not null)`),
    check("outreach_drafts_sent_requires_ts", sql`${t.status}::text <> 'SENT' or ${t.sentAt} is not null`),
    check("outreach_drafts_sent_ts_only_when_sent", sql`${t.sentAt} is null or ${t.status}::text = 'SENT'`),
    check("outreach_drafts_failed_requires_reason", sql`${t.status}::text <> 'FAILED' or ${t.failureReason} is not null`),
    // LinkedIn is draft-only: the user sends it manually, so it never enters the worker's SENDING state.
    check(
      "outreach_drafts_linkedin_never_sending",
      sql`${t.channel}::text <> 'LINKEDIN' or ${t.status}::text <> 'SENDING'`,
    ),
    check(
      "outreach_drafts_email_needs_subject",
      sql`${t.channel}::text <> 'EMAIL' or ${t.status}::text in ('DRAFT','REJECTED') or (${t.subject} is not null and length(btrim(${t.subject})) > 0)`,
    ),
  ],
);

/* -------------------------------------------------------------------------- */
/* outreach_events (audit log of outreach status changes and edits)           */
/* -------------------------------------------------------------------------- */

/** Never store message bodies in metadata; versions, ids and flags only. */
export const outreachEvents = pgTable(
  "outreach_events",
  {
    id: id(),
    draftId: uuid("draft_id")
      .notNull()
      .references(() => outreachDrafts.id, { onDelete: "cascade" }),
    fromStatus: outreachStatus("from_status"),
    toStatus: outreachStatus("to_status").notNull(),
    actor: statusActor("actor").notNull(),
    message: text("message"),
    metadata: jsonb("metadata").$type<EventMetadata>().notNull().default(sql`'{}'::jsonb`),
    createdAt: createdAt(),
  },
  (t) => [index("outreach_events_draft_created_idx").on(t.draftId, t.createdAt)],
);

/* -------------------------------------------------------------------------- */
/* Relations                                                                  */
/* -------------------------------------------------------------------------- */

export const usersRelations = relations(users, ({ many }) => ({
  sessions: many(sessions),
  accounts: many(accounts),
  candidateProfiles: many(candidateProfiles),
  applications: many(applications),
  outreachDrafts: many(outreachDrafts),
}));

export const sessionsRelations = relations(sessions, ({ one }) => ({
  user: one(users, { fields: [sessions.userId], references: [users.id] }),
}));

export const accountsRelations = relations(accounts, ({ one }) => ({
  user: one(users, { fields: [accounts.userId], references: [users.id] }),
}));

export const candidateProfilesRelations = relations(candidateProfiles, ({ one, many }) => ({
  user: one(users, { fields: [candidateProfiles.userId], references: [users.id] }),
  applications: many(applications),
}));

export const applicationsRelations = relations(applications, ({ one, many }) => ({
  user: one(users, { fields: [applications.userId], references: [users.id] }),
  candidateProfile: one(candidateProfiles, {
    fields: [applications.candidateProfileId],
    references: [candidateProfiles.id],
  }),
  events: many(applicationEvents),
  outreachDrafts: many(outreachDrafts),
}));

export const applicationEventsRelations = relations(applicationEvents, ({ one }) => ({
  application: one(applications, { fields: [applicationEvents.applicationId], references: [applications.id] }),
}));

export const outreachDraftsRelations = relations(outreachDrafts, ({ one, many }) => ({
  user: one(users, { fields: [outreachDrafts.userId], references: [users.id] }),
  application: one(applications, { fields: [outreachDrafts.applicationId], references: [applications.id] }),
  events: many(outreachEvents),
}));

export const outreachEventsRelations = relations(outreachEvents, ({ one }) => ({
  draft: one(outreachDrafts, { fields: [outreachEvents.draftId], references: [outreachDrafts.id] }),
}));

/* -------------------------------------------------------------------------- */
/* Inferred types                                                             */
/* -------------------------------------------------------------------------- */

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type CandidateProfile = typeof candidateProfiles.$inferSelect;
export type NewCandidateProfile = typeof candidateProfiles.$inferInsert;
export type Application = typeof applications.$inferSelect;
export type NewApplication = typeof applications.$inferInsert;
export type ApplicationEvent = typeof applicationEvents.$inferSelect;
export type NewApplicationEvent = typeof applicationEvents.$inferInsert;
export type OutreachDraft = typeof outreachDrafts.$inferSelect;
export type NewOutreachDraft = typeof outreachDrafts.$inferInsert;
export type OutreachEvent = typeof outreachEvents.$inferSelect;
export type NewOutreachEvent = typeof outreachEvents.$inferInsert;
export type ApplicationStatus = (typeof applicationStatus.enumValues)[number];
export type OutreachStatus = (typeof outreachStatus.enumValues)[number];
export type OutreachChannel = (typeof outreachChannel.enumValues)[number];

/* -------------------------------------------------------------------------- */
/* Job discovery                                                              */
/* -------------------------------------------------------------------------- */

/** A company job list on a public ATS. Shared by all users; the worker fetches each one on a schedule. */
export const jobSources = pgTable(
  "job_sources",
  {
    id: id(),
    ats: jobSourceAts("ats").notNull(),
    slug: text("slug").notNull(),
    label: text("label").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    lastSyncedAt: tstz("last_synced_at"),
    /** A short code only (NOT_FOUND, HTTP_ERROR, ...), never a response body. */
    lastErrorCode: text("last_error_code"),
    consecutiveFailures: integer("consecutive_failures").notNull().default(0),
    openJobCount: integer("open_job_count").notNull().default(0),
    /** Real-time feed state (separate from the slow sync above): HTTP validators, last poll and backoff. */
    feedEtag: text("feed_etag"),
    feedLastModified: text("feed_last_modified"),
    feedCheckedAt: tstz("feed_checked_at"),
    feedBackoffUntil: tstz("feed_backoff_until"),
    feedFailures: integer("feed_failures").notNull().default(0),
    /** Created by startup discovery: counted against MAX_STARTUP_SOURCES, not MAX_JOB_SOURCES. */
    startup: boolean("startup").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("job_sources_ats_slug_uq").on(t.ats, t.slug),
    index("job_sources_enabled_synced_idx").on(t.enabled, t.lastSyncedAt),
    check("job_sources_failures_nonneg", sql`${t.consecutiveFailures} >= 0`),
  ],
);

/**
 * One company from a public startup list (domain/startups.ts) and where finding its job board stands. Shared, public
 * data only. `sourceId` links it to the board its roles come from; one company per board.
 */
export const startupCompanies = pgTable(
  "startup_companies",
  {
    id: id(),
    /** Which list: "yc". */
    source: text("source").notNull(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    websiteHost: text("website_host"),
    /** e.g. "W24". */
    batch: text("batch"),
    stage: text("stage"),
    teamSize: integer("team_size"),
    industries: jsonb("industries").$type<string[]>().notNull(),
    /** Resolution order: 0 North Carolina, 1 elsewhere in the US or remote, 2 the rest. */
    priority: integer("priority").notNull(),
    launchedAt: tstz("launched_at"),
    /** Still active and hiring in the last list read. */
    active: boolean("active").notNull().default(true),
    listedAt: tstz("listed_at").notNull(),
    boardAts: jobSourceAts("board_ats"),
    boardToken: text("board_token"),
    sourceId: uuid("source_id").references(() => jobSources.id, { onDelete: "set null" }),
    lastTriedAt: tstz("last_tried_at"),
    /** found | none | error | capped | duplicate; null = never tried. */
    outcome: text("outcome"),
    failures: integer("failures").notNull().default(0),
    nextTryAt: tstz("next_try_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("startup_companies_source_slug_uq").on(t.source, t.slug),
    uniqueIndex("startup_companies_job_source_uq").on(t.sourceId),
    index("startup_companies_due_idx").on(t.active, t.nextTryAt, t.priority),
  ],
);

/** One open role. Only what the inbox needs: no description text is stored. */
export const jobPostings = pgTable(
  "job_postings",
  {
    id: id(),
    sourceId: uuid("source_id")
      .notNull()
      .references(() => jobSources.id, { onDelete: "cascade" }),
    externalId: text("external_id").notNull(),
    title: text("title").notNull(),
    location: text("location").notNull().default(""),
    country: text("country"),
    remote: boolean("remote"),
    url: text("url").notNull(),
    urlNormalized: text("url_normalized").notNull(),
    /** Set only for lists that cover many companies (SimplifyJobs); otherwise the source's label is the company. */
    company: text("company"),
    /** When this role appeared on the SimplifyJobs list (its posted date for rows already there at the first read). */
    simplifyListedAt: tstz("simplify_listed_at"),
    /** When TheirStack first reported this role (domain/theirstack.ts). */
    theirstackListedAt: tstz("theirstack_listed_at"),
    /** Which other GitHub lists name this role (keys in domain/github-lists.ts), and since when. */
    githubLists: text("github_lists").array().notNull().default(sql`'{}'::text[]`),
    githubListedAt: tstz("github_listed_at"),
    /** Highest "N years of experience" the posting text asks for; null when it asks for none or text was not available. */
    minYears: integer("min_years"),
    /** Facts read from the posting text for the fit score (never the text itself). Validate with jobSignalsSchema. */
    signals: jsonb("signals").$type<JobSignals>(),
    postedAt: tstz("posted_at"),
    /** The job board's own "last updated" time, when it has one (Greenhouse). */
    atsUpdatedAt: tstz("ats_updated_at"),
    firstSeenAt: tstz("first_seen_at").notNull().defaultNow(),
    lastSeenAt: tstz("last_seen_at").notNull().defaultNow(),
    closedAt: tstz("closed_at"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("job_postings_source_external_uq").on(t.sourceId, t.externalId),
    index("job_postings_open_idx").on(t.closedAt, t.lastSeenAt),
    index("job_postings_source_idx").on(t.sourceId),
    index("job_postings_url_idx").on(t.urlNormalized),
  ],
);

/** The user's saved search (one per user). */
export const jobSearches = pgTable(
  "job_searches",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** "NC software", "remote data": up to five per user, their matches together. */
    name: text("name").notNull().default("My search"),
    criteria: jsonb("criteria").$type<JobCriteria>().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("job_searches_user_name_uq").on(t.userId, sql`lower(${t.name})`)],
);

/** A posting that fits a user's search. The user decides what gets queued; nothing is applied to automatically. */
export const jobMatches = pgTable(
  "job_matches",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    postingId: uuid("posting_id")
      .notNull()
      .references(() => jobPostings.id, { onDelete: "cascade" }),
    score: integer("score").notNull(),
    status: jobMatchStatus("status").notNull().default("NEW"),
    applicationId: uuid("application_id").references(() => applications.id, { onDelete: "set null" }),
    /** scoreFit at feed ingest; null for matches the feed has not looked at. */
    fitScore: integer("fit_score"),
    /** When the user first had this match on screen; null shows a NEW badge. */
    seenAt: tstz("seen_at"),
    autoQueuedAt: tstz("auto_queued_at"),
    /** When first-hour mode queued it (domain/first-hour.ts). */
    firstHourQueuedAt: tstz("first_hour_queued_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("job_matches_user_posting_uq").on(t.userId, t.postingId),
    index("job_matches_user_status_score_idx").on(t.userId, t.status, t.score.desc()),
    check("job_matches_score_range", sql`${t.score} between 0 and 100`),
  ],
);

export type JobSourceAts = (typeof jobSourceAts.enumValues)[number];
export type JobMatchStatus = (typeof jobMatchStatus.enumValues)[number];

/* -------------------------------------------------------------------------- */
/* Real-time job feed                                                         */
/* -------------------------------------------------------------------------- */

export const watchAddedVia = pgEnum("watch_added_via", ["manual", "seed", "discovered"]);

/** Companies a user wants polled every few minutes. */
export const jobWatchCompanies = pgTable(
  "job_watch_companies",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    ats: jobSourceAts("ats").notNull(),
    token: text("token").notNull(),
    name: text("name").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    addedVia: watchAddedVia("added_via").notNull().default("manual"),
    /** A discovered company the user has not accepted yet (never polled). */
    suggested: boolean("suggested").notNull().default(false),
    /** Kept after "remove" so seeding and discovery never bring it back. */
    removedAt: tstz("removed_at"),
    lastCheckedAt: tstz("last_checked_at"),
    /** "OK" or a short error code. */
    lastStatus: text("last_status"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("job_watch_companies_user_ats_token_uq").on(t.userId, t.ats, t.token), index("job_watch_companies_ats_token_idx").on(t.ats, t.token)],
);

/** In-app alerts. One per user and posting, which is what stops a posting alerting twice. */
export const notifications = pgTable(
  "notifications",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** Null for alerts that are not about a posting (kind "prepared"). */
    postingId: uuid("posting_id").references(() => jobPostings.id, { onDelete: "cascade" }),
    /** "job" = a posting that fits; "prepared" = applications are waiting on /review. */
    kind: text("kind").notNull().default("job"),
    title: text("title").notNull(),
    company: text("company").notNull(),
    url: text("url").notNull(),
    score: integer("score").notNull(),
    readAt: tstz("read_at"),
    emailedAt: tstz("emailed_at"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("notifications_user_posting_uq").on(t.userId, t.postingId), index("notifications_user_read_idx").on(t.userId, t.readAt, t.createdAt.desc())],
);

/* -------------------------------------------------------------------------- */
/* Run limits                                                                 */
/* -------------------------------------------------------------------------- */

/** Per-user settings that are not part of a candidate profile. No row = defaults. */
export const userSettings = pgTable(
  "user_settings",
  {
    userId: uuid("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    dailyRunCap: integer("daily_run_cap").notNull().default(25),
    /** Vacation mode (domain/vacation.ts). `until` is the last day off, in the user's zone; null = until switched off. */
    vacationOn: boolean("vacation_on").notNull().default(false),
    vacationUntil: date("vacation_until", { mode: "string" }),
    /** Most applications ApplyOS starts on its own at one company in 30 days (domain/company-cap.ts). */
    companyAutoCap: integer("company_auto_cap").notNull().default(3),
    tailorResume: boolean("tailor_resume").notNull().default(false),
    /** Opt-in: a run writes the tailored resume and uploads it without the user reading it. Needs tailorResume. */
    tailorAutoUse: boolean("tailor_auto_use").notNull().default(false),
    /** Cover letters (domain/cover-letter.ts): off | when_required | always_when_offered. */
    coverLetterMode: text("cover_letter_mode").notNull().default("when_required"),
    /** Opt-in: a letter with no finding at all is used without the user reading it. */
    coverLetterAutoUse: boolean("cover_letter_auto_use").notNull().default(false),
    coverLetterIncludeLinks: boolean("cover_letter_include_links").notNull().default(false),
    coverLetterIncludeContact: boolean("cover_letter_include_contact").notNull().default(false),
    /** Real-time feed opt-ins: both off until the user turns them on. */
    feedEmailAlerts: boolean("feed_email_alerts").notNull().default(false),
    autoQueue: boolean("auto_queue").notNull().default(false),
    feedDigestAt: tstz("feed_digest_at"),
    /** Opt-in: startups with matching roles are added to the watchlist instead of only suggested. */
    autoWatchStartups: boolean("auto_watch_startups").notNull().default(false),
    /** How long a run waits for an absent user before the filled form is parked (domain/prepared.ts). */
    parkAfterMinutes: integer("park_after_minutes").notNull().default(10),
    /** Park an idle wait sooner when another application is waiting for a runner (domain/free-slot.ts). Null or 0 = off. */
    freeSlotAfterMinutes: integer("free_slot_after_minutes").default(2),
    /** "How long to keep a form open for me" (domain/hold-policy.ts). Null = derived from the two older settings above. */
    keepOpenSeconds: integer("keep_open_seconds"),
    watchlistSeededAt: tstz("watchlist_seeded_at"),
    /** Automatic submission: opt-in, off by default (domain/auto-submit-gate.ts). */
    autoSubmitEnabled: boolean("auto_submit_enabled").notNull().default(false),
    autoSubmitDailyCap: integer("auto_submit_daily_cap").notNull().default(10),
    autoSubmitAllowAiEssays: boolean("auto_submit_allow_ai_essays").notNull().default(true),
    /** Lower-cased company names or board slugs that are never submitted automatically. */
    autoSubmitBlockedCompanies: text("auto_submit_blocked_companies").array().notNull().default(sql`'{}'::text[]`),
    /** Submit lock (domain/submit-lock.ts): while on, nothing is sent from any route. For test rounds. */
    submitLock: boolean("submit_lock").notNull().default(false),
    /** Web Push on the user's subscribed devices. Without a subscription nothing is sent either way. */
    pushEnabled: boolean("push_enabled").notNull().default(true),
    /** Assumptions behind the "time saved" ESTIMATE (domain/analytics.ts); the user can change them. */
    manualSecondsPerField: integer("manual_seconds_per_field").notNull().default(20),
    manualOverheadSeconds: integer("manual_overhead_seconds").notNull().default(180),
    /** Overnight batch mode (domain/overnight.ts): off by default. Times are minutes after local midnight. */
    overnightEnabled: boolean("overnight_enabled").notNull().default(false),
    overnightStartMinute: integer("overnight_start_minute").notNull().default(1380),
    overnightEndMinute: integer("overnight_end_minute").notNull().default(420),
    overnightTimeZone: text("overnight_time_zone").notNull().default("America/New_York"),
    overnightMaxPerNight: integer("overnight_max_per_night").notNull().default(10),
    overnightSource: text("overnight_source").$type<OvernightSource>().notNull().default("queued"),
    overnightFitThreshold: integer("overnight_fit_threshold").notNull().default(80),
    overnightParallel: integer("overnight_parallel").notNull().default(2),
    /** First-hour mode (domain/first-hour.ts): off by default. */
    firstHourMode: boolean("first_hour_mode").notNull().default(false),
    firstHourMinFit: integer("first_hour_min_fit").notNull().default(85),
    firstHourMaxPerDay: integer("first_hour_max_per_day").notNull().default(5),
    /** The email new Workday accounts use. Null = the profile's email. */
    workdayAliasEmail: text("workday_alias_email"),
    /** Opt-in: a Workday account wall creates the account without the user's tap. Dated when switched on. */
    workdayAutoCreate: boolean("workday_auto_create").notNull().default(false),
    workdayAutoCreateAt: timestamp("workday_auto_create_at", { withTimezone: true }),
    /** Demo mode (domain/demo-mask.ts): masks personal data on screen only. Stored data is never changed. */
    demoMode: boolean("demo_mode").notNull().default(false),
    demoHideSchool: boolean("demo_hide_school").notNull().default(false),
    demoHideEmployers: boolean("demo_hide_employers").notNull().default(false),
    /** "Read forms first" (domain/xray.ts): look at a new application's form before filling it. */
    xrayEnabled: boolean("xray_enabled").notNull().default(true),
    /** The longest a new application waits for the user's answers. 0 = never waits. */
    xrayWaitMinutes: integer("xray_wait_minutes").notNull().default(30),
    /** "Since you were gone" on Today (domain/today.ts): the last look, and where the current visit's news begins. */
    todaySeenAt: tstz("today_seen_at"),
    todaySinceAt: tstz("today_since_at"),
    /** The first-week checklist was dismissed or finished. */
    checklistDoneAt: tstz("checklist_done_at"),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("user_settings_xray_wait_range", sql`${t.xrayWaitMinutes} between 0 and 240`),
    check("user_settings_cover_letter_mode", sql`${t.coverLetterMode} in ('off', 'when_required', 'always_when_offered')`),
    check("user_settings_park_after_range", sql`${t.parkAfterMinutes} between 2 and 60`),
    check("user_settings_keep_open_range", sql`${t.keepOpenSeconds} between 30 and 3600`),
    check("user_settings_free_slot_range", sql`${t.freeSlotAfterMinutes} between 0 and 30`),
    check("user_settings_daily_run_cap_range", sql`${t.dailyRunCap} between 1 and 100`),
    check("user_settings_company_auto_cap_range", sql`${t.companyAutoCap} between 1 and 20`),
    check("user_settings_auto_submit_cap_range", sql`${t.autoSubmitDailyCap} between 1 and 50`),
    check("user_settings_auto_submit_blocked_max", sql`cardinality(${t.autoSubmitBlockedCompanies}) <= 100`),
    check("user_settings_manual_field_range", sql`${t.manualSecondsPerField} between 1 and 600`),
    check("user_settings_manual_overhead_range", sql`${t.manualOverheadSeconds} between 0 and 3600`),
    check(
      "user_settings_overnight_window",
      sql`${t.overnightStartMinute} between 0 and 1439 and ${t.overnightEndMinute} between 0 and 1439 and ${t.overnightStartMinute} <> ${t.overnightEndMinute}`,
    ),
    check("user_settings_first_hour_fit_range", sql`${t.firstHourMinFit} between 60 and 100`),
    check("user_settings_first_hour_max_range", sql`${t.firstHourMaxPerDay} between 1 and 20`),
    check("user_settings_overnight_max_range", sql`${t.overnightMaxPerNight} between 1 and 50`),
    check("user_settings_overnight_source", sql`${t.overnightSource} in ('queued', 'queued_and_matches')`),
    check("user_settings_overnight_fit_range", sql`${t.overnightFitThreshold} between 0 and 100`),
    check("user_settings_overnight_parallel_range", sql`${t.overnightParallel} between 1 and 20`),
  ],
);

/** One row per user per night of overnight batch mode. Counts only. */
export const overnightRuns = pgTable(
  "overnight_runs",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** The local date the window started, YYYY-MM-DD. */
    night: text("night").notNull(),
    /** Applications released to the run queue; never above the nightly limit. */
    released: integer("released").notNull().default(0),
    filled: integer("filled").notNull().default(0),
    submitted: integer("submitted").notNull().default(0),
    needsYou: integer("needs_you").notNull().default(0),
    prepared: integer("prepared").notNull().default(0),
    failed: integer("failed").notNull().default(0),
    /** Null until the morning summary has been written. */
    summarizedAt: tstz("summarized_at"),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.night] })],
);

/** One row per browser or phone that asked for Web Push. The endpoint and keys are secrets: never log them. */
export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    /** A short device label, e.g. "iPhone". */
    userAgent: text("user_agent"),
    createdAt: createdAt(),
    lastSuccessAt: tstz("last_success_at"),
    failureCount: integer("failure_count").notNull().default(0),
  },
  (t) => [uniqueIndex("push_subscriptions_endpoint_uq").on(t.endpoint), index("push_subscriptions_user_idx").on(t.userId)],
);

/** Runs the user started per UTC day, so the daily cap can be reserved atomically. */
export const runUsage = pgTable(
  "run_usage",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    used: integer("used").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.userId, t.day] }), check("run_usage_used_nonneg", sql`${t.used} >= 0`)],
);

/* -------------------------------------------------------------------------- */
/* Automatic submission                                                       */
/* -------------------------------------------------------------------------- */

/**
 * One row per Submit press by the worker, written BEFORE the click (submitted_at stays null until the site confirms).
 * The partial unique index allows one automatic press per application, ever.
 */
export const submissions = pgTable(
  "submissions",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    attempt: integer("attempt").notNull(),
    /** False = the user's own "Submit" tap on the ready page. Those never count toward anything automatic. */
    auto: boolean("auto").notNull().default(true),
    submittedAt: tstz("submitted_at"),
    /** Storage keys of full-page screenshots; cleared (with the files) after the retention period. */
    beforeKey: text("before_key"),
    afterKey: text("after_key"),
    /** Reasons and field labels only, never values. */
    gateSnapshot: jsonb("gate_snapshot").$type<GateSnapshot>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("submissions_app_uq").on(t.applicationId),
    index("submissions_user_app_idx").on(t.userId, t.applicationId),
    index("submissions_created_idx").on(t.createdAt),
  ],
);

/**
 * Which device was used to send, or could have sent, an application: a tap on ApplyOS's Submit, or mouse and keyboard
 * in the live view (where the site's own button can be pressed). A record only: nothing decides anything from it.
 */
export const submitPresses = pgTable(
  "submit_presses",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    attempt: integer("attempt").notNull(),
    kind: text("kind").$type<"SUBMIT" | "CONTROL">().notNull(),
    /** The sign-in it came from. No foreign key: the record outlives a sign-out. */
    sessionId: uuid("session_id"),
    signedInAt: tstz("signed_in_at"),
    /** A short name such as "Chrome on a Mac" (domain/submit-press.ts). The user agent itself is not kept. */
    device: text("device").notNull(),
    createdAt: createdAt(),
    /** CONTROL: the last input. SUBMIT: the same as created_at. */
    lastAt: tstz("last_at").notNull().defaultNow(),
  },
  (t) => [
    index("submit_presses_app_idx").on(t.applicationId, t.createdAt),
    check("submit_presses_kind", sql`${t.kind} in ('SUBMIT', 'CONTROL')`),
  ],
);

/* -------------------------------------------------------------------------- */
/* Tailored resumes                                                           */
/* -------------------------------------------------------------------------- */

export const tailoredResumeStatus = pgEnum("tailored_resume_status", ["DRAFT", "APPROVED", "REJECTED"]);

/** Facts the user adds for tailoring (impact, technologies, projects). Validate with resumeFactsSchema. */
export const resumeFacts = pgTable("resume_facts", {
  candidateProfileId: uuid("candidate_profile_id")
    .primaryKey()
    .references(() => candidateProfiles.id, { onDelete: "cascade" }),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  data: jsonb("data").$type<ResumeFacts>().notNull(),
  updatedAt: updatedAt(),
});

/** One resume written for one application. Only an APPROVED one is ever uploaded (by the user, or see autoApproved). Holds personal data: never log it. */
export const tailoredResumes = pgTable(
  "tailored_resumes",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    status: tailoredResumeStatus("status").notNull().default("DRAFT"),
    /** APPROVED by a run under tailorAutoUse, not by the user. Any later review by the user clears it. */
    autoApproved: boolean("auto_approved").notNull().default(false),
    content: jsonb("content").$type<TailoredResume>().notNull(),
    lint: jsonb("lint").$type<LintReport>().notNull(),
    fileKey: text("file_key").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("tailored_resumes_app_idx").on(t.userId, t.applicationId, t.createdAt.desc()),
    uniqueIndex("tailored_resumes_one_approved_uq").on(t.applicationId).where(sql`${t.status} = 'APPROVED'`),
  ],
);

export const coverLetterStatus = pgEnum("cover_letter_status", ["DRAFT", "APPROVED", "REJECTED"]);

/** One cover letter per application (domain/cover-letter.ts). `content` is personal data: never log it. */
export const coverLetters = pgTable(
  "cover_letters",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    status: coverLetterStatus("status").notNull().default("DRAFT"),
    /** Null until the first draft is written. Validate with letterContentSchema / letterLintSchema. */
    content: jsonb("content").$type<LetterContent>(),
    lint: jsonb("lint").$type<LetterLint>(),
    autoApproved: boolean("auto_approved").notNull().default(false),
    /** Bumped by every change to the text or status: edits and approval are compare-and-swap on it. */
    version: integer("version").notNull().default(0),
    /** QUEUED while being written, a short failure code after one, else null. */
    generation: text("generation"),
    /** How the letter got on the form: SENDING, ON_FORM, WAITING, FAILED or BUSY. */
    formState: text("form_state"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("cover_letters_application_uq").on(t.applicationId),
    index("cover_letters_user_idx").on(t.userId),
    check("cover_letters_approved_has_content", sql`${t.status} <> 'APPROVED' or ${t.content} is not null`),
  ],
);

/** Per application: the captured posting text (public page text) and where tailoring stands. */
export const applicationTailoring = pgTable("application_tailoring", {
  applicationId: uuid("application_id")
    .primaryKey()
    .references(() => applications.id, { onDelete: "cascade" }),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  postingText: text("posting_text"),
  /** QUEUED while a job is pending; a short code (never text from the model or page) after a failure; else null. */
  generation: text("generation"),
  /** Which resume the last run uploaded, when tailoring was on or a tailored one existed: TAILORED or ORIGINAL. */
  resumeUsed: text("resume_used"),
  updatedAt: updatedAt(),
});

/**
 * A filled form parked for the user (the application is FAILED with failure_code PREPARED). `answers` is personal data:
 * AES-256-GCM, never logged, dropped after 30 days, and the row is deleted on submit or discard.
 */
export const preparedApplications = pgTable(
  "prepared_applications",
  {
    applicationId: uuid("application_id")
      .primaryKey()
      .references(() => applications.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    attempt: integer("attempt").notNull(),
    /** Null without an encryption key, or once expired: the next run then fills from the profile alone. */
    answers: jsonb("answers").$type<PreparedEnvelope>(),
    /** Field labels still needed, and gate reasons. Never values. */
    needs: jsonb("needs").$type<string[]>().notNull(),
    notes: jsonb("notes").$type<string[]>().notNull(),
    reason: humanActionReason("reason").notNull(),
    /** The run had been handed to the user. Sticky across re-parks. */
    humanTouched: boolean("human_touched").notNull(),
    /** False once anything on the form needs the user's eyes: such a form is never submitted automatically. Sticky. */
    autoEligible: boolean("auto_eligible").notNull(),
    tailoredResumeId: uuid("tailored_resume_id").references(() => tailoredResumes.id, { onDelete: "set null" }),
    /** Saved while the run was still going (not a park): answers kept against a crash. */
    checkpoint: boolean("checkpoint").notNull().default(false),
    /** What a park waits for before it comes back by itself (domain/auto-return.ts). Labels only. */
    waiting: jsonb("waiting").$type<WaitingFor>(),
    /** Discarded, but kept for the few minutes it can be undone (domain/bulk.ts). Then the row is removed. */
    discardedAt: tstz("discarded_at"),
    /** The application's note before the discard, put back by undo. */
    discardedReason: text("discarded_reason"),
    createdAt: createdAt(),
  },
  (t) => [index("prepared_applications_user_idx").on(t.userId), index("prepared_applications_created_idx").on(t.createdAt)],
);

/**
 * One "I agree - tick this box" given while the browser was closed: one application, the next run only, at most 24 h.
 * `envelope` holds the label and the exact wording, encrypted. Deleted when taken.
 */
export const consentGrants = pgTable("consent_grants", {
  applicationId: uuid("application_id")
    .primaryKey()
    .references(() => applications.id, { onDelete: "cascade" }),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  forAttempt: integer("for_attempt").notNull(),
  envelope: jsonb("envelope").$type<ConsentEnvelope>().notNull(),
  createdAt: createdAt(),
});

/** What the ops service did (restarts, requeues, updates). System-wide: no user data, ids or values. 30 days. */
export const opsEvents = pgTable(
  "ops_events",
  {
    id: id(),
    time: timestamp("time", { withTimezone: true }).notNull().defaultNow(),
    checkName: text("check_name").notNull(),
    action: text("action").notNull(),
    result: text("result").notNull(),
  },
  (t) => [index("ops_events_time_idx").on(t.time)],
);

/* -------------------------------------------------------------------------- */
/* Warm-intro engine                                                          */
/* -------------------------------------------------------------------------- */

export const contactRelationship = pgEnum("contact_relationship", ["coworker", "classmate", "alumni", "friend", "recruiter", "other"]);
export const contactSource = pgEnum("contact_source", ["csv", "manual"]);
export const referralStatus = pgEnum("referral_status", ["DRAFT", "SENT_BY_USER", "REPLIED", "REFERRED"]);

/** People the user knows, from their own export or typed in. Personal data: never log. */
export const contacts = pgTable(
  "contacts",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    firstName: text("first_name").notNull(),
    lastName: text("last_name").notNull(),
    company: text("company").notNull(),
    /** companyKey(company) from domain/company-match.ts. */
    companyKey: text("company_key").notNull(),
    title: text("title").notNull().default(""),
    profileUrl: text("profile_url"),
    email: text("email"),
    relationship: contactRelationship("relationship").notNull().default("other"),
    uncwAlum: boolean("uncw_alum").notNull().default(false),
    source: contactSource("source").notNull(),
    connectedOn: date("connected_on"),
    notes: text("notes").notNull().default(""),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("contacts_user_profile_url_uq").on(t.userId, t.profileUrl).where(sql`${t.profileUrl} is not null`),
    index("contacts_user_company_idx").on(t.userId, t.companyKey),
    check("contacts_profile_url_linkedin", sql`${t.profileUrl} is null or ${t.profileUrl} like 'https://www.linkedin.com/in/%'`),
  ],
);

/** A referral ask the user sends themselves. Deliberately separate from outreach_drafts, which has a send pipeline. */
export const referralAsks = pgTable(
  "referral_asks",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    company: text("company").notNull(),
    role: text("role").notNull(),
    channel: outreachChannel("channel").notNull(),
    subject: text("subject"),
    message: text("message").notNull(),
    /** "template" until the worker replaces it with a model draft ("ai"). */
    source: text("source").notNull().default("template"),
    status: referralStatus("status").notNull().default("DRAFT"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("referral_asks_contact_job_uq").on(t.contactId, t.company, t.role, t.channel),
    index("referral_asks_user_idx").on(t.userId),
  ],
);

export type Contact = typeof contacts.$inferSelect;
export type ReferralAsk = typeof referralAsks.$inferSelect;

/**
 * The run timeline (domain/run-timeline.ts): what happened in each attempt. Labels are sanitized field or page names,
 * never values. `snapshot_key` points at an optional screenshot (personal data, cleared after 30 days).
 */
export const runSteps = pgTable(
  "run_steps",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    attempt: integer("attempt").notNull(),
    seq: integer("seq").notNull(),
    at: tstz("at").notNull(),
    kind: text("kind").$type<StepKind>().notNull(),
    label: text("label"),
    counts: jsonb("counts").$type<StepCounts>(),
    /** On the step that closes a wait: whether the user did anything during it. */
    acted: boolean("acted"),
    snapshotKey: text("snapshot_key"),
  },
  (t) => [
    uniqueIndex("run_steps_app_attempt_seq_uq").on(t.applicationId, t.attempt, t.seq),
    index("run_steps_user_app_idx").on(t.userId, t.applicationId),
    index("run_steps_at_idx").on(t.at),
    check(
      "run_steps_kind_valid",
      sql`${t.kind} in ('OPENED','PAGE','FIELD_FILLED','AI_ANSWERED','RESUME_UPLOADED','WAITING_FOR_YOU','RESUMED','SUBMITTED','PARKED','FAILED')`,
    ),
  ],
);

export const workdayAccountStatus = pgEnum("workday_account_status", WORKDAY_ACCOUNT_STATUSES);

/**
 * Accounts ApplyOS created with the user's approval, one per user and exact host: Workday tenants
 * (domain/workday-account.ts) and other job sites (domain/site-account.ts). `tenant_host` is that host.
 */
export const workdayAccounts = pgTable(
  "workday_accounts",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tenantHost: text("tenant_host").notNull(),
    /** workday | icims | generic. */
    system: text("system").notNull().default("workday"),
    company: text("company").notNull(),
    email: text("email").notNull(),
    /** AES-256-GCM under VAULT_ENCRYPTION_KEY, bound to user + tenant. Never the password itself. */
    password: jsonb("password_envelope").$type<VaultEnvelope>().notNull(),
    status: workdayAccountStatus("status").notNull().default("PENDING_VERIFICATION"),
    /** Set once the user has been shown the password. */
    passwordSeenAt: tstz("password_seen_at"),
    lastSignInAt: tstz("last_sign_in_at"),
    /** "Sign in to all" is waiting for a sign-in here before it reopens the other applications at this employer. */
    followRequestedAt: tstz("follow_requested_at"),
    statusChangedAt: tstz("status_changed_at").notNull().defaultNow(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("workday_accounts_user_tenant_uq").on(t.userId, t.tenantHost),
    check("workday_accounts_system_valid", sql`${t.system} in ('workday','icims','generic')`),
  ],
);

/** "Skill-to-offer" plans, one per user and skill (domain/skill-plan.ts). */
export const skillPlans = pgTable(
  "skill_plans",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    skill: text("skill").notNull(),
    status: text("status").$type<SkillPlanStatus>().notNull().default("PLANNED"),
    plan: jsonb("plan").$type<StoredPlan>().notNull(),
    repoUrl: text("repo_url"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("skill_plans_user_skill_uq").on(t.userId, t.skill),
    check("skill_plans_status_valid", sql`${t.status} in ('PLANNED','IN_PROGRESS','DONE','DROPPED')`),
    check("skill_plans_repo_github", sql`${t.repoUrl} is null or ${t.repoUrl} like 'https://github.com/%'`),
  ],
);

/* -------------------------------------------------------------------------- */
/* application_outcomes: what the user says happened after submitting         */
/* -------------------------------------------------------------------------- */

export const applicationOutcomes = pgTable(
  "application_outcomes",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    stage: text("stage").$type<OutcomeStage>().notNull(),
    at: timestamp("at", { withTimezone: true }).notNull(),
    note: text("note"),
    offerDeadline: date("offer_deadline", { mode: "string" }),
    /** When the interview is, for the calendar file. */
    interviewAt: timestamp("interview_at", { withTimezone: true }),
    /** When the "offer deadline" push went out: once per offer. */
    notifiedAt: timestamp("notified_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("application_outcomes_app_stage_uq").on(t.applicationId, t.stage),
    index("application_outcomes_user_idx").on(t.userId),
    check("application_outcomes_stage", sql`${t.stage} in ('REPLIED','INTERVIEW','OFFER','REJECTED','WITHDRAWN')`),
    check("application_outcomes_note_length", sql`${t.note} is null or length(${t.note}) <= 200`),
    check("application_outcomes_interview_only", sql`${t.interviewAt} is null or ${t.stage} = 'INTERVIEW'`),
    check("application_outcomes_deadline_offer_only", sql`${t.offerDeadline} is null or ${t.stage} = 'OFFER'`),
  ],
);

/* -------------------------------------------------------------------------- */
/* base_resumes: the user's other resume files, beside the default profile's   */
/* -------------------------------------------------------------------------- */

export const baseResumes = pgTable(
  "base_resumes",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    fileKey: text("file_key").notNull(),
    /** Technology names read from the file, to pick between resumes. Nothing else of it is stored. */
    tech: text("tech").array().notNull().default(sql`'{}'::text[]`),
    createdAt: createdAt(),
  },
  (t) => [index("base_resumes_user_idx").on(t.userId)],
);

/* -------------------------------------------------------------------------- */
/* sent_records: what each company received, kept until the user deletes it    */
/* -------------------------------------------------------------------------- */

export const sentRecords = pgTable(
  "sent_records",
  {
    applicationId: uuid("application_id")
      .primaryKey()
      .references(() => applications.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    attempt: integer("attempt").notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull(),
    /** AES-256-GCM (the report key ring) of SentAnswers. Null: none could be kept. Personal data: never log it. */
    answers: jsonb("answers").$type<ReportEnvelope>(),
    /** Our own copy of the resume file that went up (storage key). */
    resumeKey: text("resume_key"),
    resumeTailored: boolean("resume_tailored").notNull().default(false),
    /** The job post's text as it was then. Public page text. */
    posting: text("posting"),
    /** The user deleted it: the row stays, empty, so it is not made again. */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("sent_records_user_idx").on(t.userId)],
);

/* -------------------------------------------------------------------------- */
/* failure_snapshots                                                           */
/* -------------------------------------------------------------------------- */

/** The scrubbed DOM structure of a field that could not be filled. No values; kept 30 days. */
export const failureSnapshots = pgTable(
  "failure_snapshots",
  {
    id: id(),
    /** Only so it goes when the account does. Never selected for the digest. */
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    ats: text("ats").notNull(),
    host: text("host").notNull(),
    label: text("label").notNull(),
    kind: text("kind").notNull(),
    outcome: text("outcome").notNull(),
    structure: jsonb("structure").$type<SnapshotNode>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("failure_snapshots_created_idx").on(t.createdAt)],
);

/**
 * Sanitized copies of real BLANK job forms, replayed in tests (domain/form-copy.ts). Never a value or anything about the
 * candidate. One per (user, site family, form); 90 days.
 */
export const formCopies = pgTable(
  "form_copies",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    ats: text("ats").notNull(),
    host: text("host").notNull(),
    hostFamily: text("host_family").notNull(),
    /** Hash of the fields' labels, kinds and required marks. */
    signature: text("signature").notNull(),
    fields: jsonb("fields").$type<FormCopyField[]>().notNull(),
    html: text("html").notNull(),
    /** The fields a live run could not fill and how their lists behaved (domain/form-copy-lists.ts). No answers. */
    failures: jsonb("failures").$type<FormFailure[]>().notNull().default([]),
    capturedAt: timestamp("captured_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("form_copies_form_uq").on(t.userId, t.hostFamily, t.signature), index("form_copies_captured_idx").on(t.capturedAt)],
);

/**
 * Verification inbox (domain/verification-mail.ts): the user's own Gmail, one per user. No message, sender, subject,
 * code or link is ever stored.
 */
export const mailConnections = pgTable(
  "mail_connections",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    address: text("address").notNull(),
    /** AES-256-GCM under VAULT_ENCRYPTION_KEY, bound to the user (lib/mail-crypto.ts). Never the app password itself. */
    password: jsonb("password_envelope").$type<VaultEnvelope>().notNull(),
    enabled: boolean("enabled").notNull().default(true),
    status: text("status").$type<"UNTESTED" | "OK" | "AUTH_FAILED" | "ERROR">().notNull().default("UNTESTED"),
    lastCheckedAt: tstz("last_checked_at"),
    lastUsedAt: tstz("last_used_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("mail_connections_user_uq").on(t.userId),
    check("mail_connections_status_valid", sql`${t.status} in ('UNTESTED','OK','AUTH_FAILED','ERROR')`),
  ],
);

/* -------------------------------------------------------------------------- */
/* X-ray and batch runs                                                       */
/* -------------------------------------------------------------------------- */

/** One form read per application: question wording and kinds only, never an answer. Kept 30 days. */
export const formXrays = pgTable(
  "form_xrays",
  {
    applicationId: uuid("application_id")
      .primaryKey()
      .references(() => applications.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    state: text("state").$type<"QUEUED" | "LOOKING" | "DONE" | "FAILED">().notNull().default("QUEUED"),
    /** Why it could not be read, or could only be read in part (domain/xray.ts). */
    code: text("code"),
    coverage: text("coverage").$type<"complete" | "first_page" | "remembered" | "not_readable">(),
    /** The filler generation that read it (domain/site-readiness.ts). */
    generation: integer("generation").notNull().default(0),
    /** Whether an AI provider was configured when the form was read. */
    aiOn: boolean("ai_on").notNull().default(false),
    questions: jsonb("questions").$type<XrayQuestion[]>().notNull().default(sql`'[]'::jsonb`),
    requestedAt: tstz("requested_at").notNull().defaultNow(),
    /** When the application stops waiting for answers. Null until the read is over. */
    waitUntil: tstz("wait_until"),
    /** Set once it no longer holds the application back. */
    releasedAt: tstz("released_at"),
    updatedAt: updatedAt(),
    createdAt: createdAt(),
  },
  (t) => [
    index("form_xrays_user_idx").on(t.userId),
    check("form_xrays_state", sql`${t.state} in ('QUEUED', 'LOOKING', 'DONE', 'FAILED')`),
    check("form_xrays_coverage", sql`${t.coverage} is null or ${t.coverage} in ('complete', 'first_page', 'remembered', 'not_readable')`),
  ],
);

/** How each attempt ended, per site (domain/site-readiness.ts). Hosts and codes only; kept 90 days. */
export const siteOutcomes = pgTable(
  "site_outcomes",
  {
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    attempt: integer("attempt").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    family: text("family").notNull(),
    board: text("board").notNull(),
    outcome: text("outcome").$type<SiteOutcome>().notNull(),
    code: text("code").$type<OutcomeCode>().notNull(),
    generation: integer("generation").notNull(),
    at: tstz("at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.applicationId, t.attempt] }),
    index("site_outcomes_user_idx").on(t.userId),
    check("site_outcomes_outcome", sql`${t.outcome} in ('FINISHED', 'USER_ONLY', 'COULD_NOT', 'BLOCKED')`),
  ],
);

/** Batch runs: the first of a group of similar applications is a test; a bad one holds the rest. */
export const batchCanaries = pgTable(
  "batch_canaries",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** The job system, or the site's host (domain/batch-runs.ts). */
    family: text("family").notNull(),
    state: text("state").$type<"TESTING" | "PASSED" | "HELD" | "OPEN">().notNull(),
    applicationId: uuid("application_id"),
    heldUntil: tstz("held_until"),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.family] }),
    check("batch_canaries_state", sql`${t.state} in ('TESTING', 'PASSED', 'HELD', 'OPEN')`),
  ],
);

/* -------------------------------------------------------------------------- */
/* TheirStack job source (server-wide, no user data)                           */
/* -------------------------------------------------------------------------- */

/** One row (id 1): whether the worker has a key, where each search got to, and backoff. Never holds the key. */
export const theirstackState = pgTable(
  "theirstack_state",
  {
    id: integer("id").primaryKey().default(1),
    enabled: boolean("enabled").notNull().default(false),
    monthlyCap: integer("monthly_cap").notNull().default(200),
    /** Per search kind, the discovered_at (ISO) the next read starts from. */
    cursors: jsonb("cursors").$type<Record<string, string>>().notNull().default({}),
    /** TheirStack ids already paid for, so they are never asked for again. */
    recentIds: jsonb("recent_ids").$type<number[]>().notNull().default([]),
    failures: integer("failures").notNull().default(0),
    backoffUntil: tstz("backoff_until"),
    /** A short code only, never a response body. */
    errorCode: text("error_code"),
    lastSuccessAt: tstz("last_success_at"),
    updatedAt: updatedAt(),
  },
  (t) => [check("theirstack_state_one_row", sql`${t.id} = 1`)],
);

/**
 * Credits charged per period, so the caps survive restarts. The `month` column is the period: a UTC month ("2027-01"),
 * a UTC day ("2027-01-01") or one search's part of a day ("2027-01-01/local").
 */
export const theirstackUsage = pgTable(
  "theirstack_usage",
  { month: text("month").primaryKey(), credits: integer("credits").notNull().default(0) },
  (t) => [check("theirstack_usage_nonneg", sql`${t.credits} >= 0`)],
);
