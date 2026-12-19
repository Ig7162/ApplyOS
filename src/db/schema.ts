import { relations, sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  EEO_ALL_DECLINE,
  type ApplicationPreferences,
  type EeoDefaults,
  type EventMetadata,
  type ResumeData,
} from "./types";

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
]);

export const statusActor = pgEnum("status_actor", ["SYSTEM", "WORKER", "USER"]);

/** VIEW = watch only; CONTROL = may send mouse/keyboard (only honored while AWAITING_HUMAN). */
export const liveViewScope = pgEnum("live_view_scope", ["VIEW", "CONTROL"]);

export const outreachChannel = pgEnum("outreach_channel", ["EMAIL", "LINKEDIN"]);

export const outreachStatus = pgEnum("outreach_status", [
  "DRAFT",
  "APPROVED",
  "SENT",
  "REJECTED",
  "FAILED",
]);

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
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("users_email_lower_uq").on(sql`lower(${t.email})`)],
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
    /** EEO answers. Sensitive: never log, never select by default. All DECLINE until the user consents. */
    eeoDefaults: jsonb("eeo_defaults")
      .$type<EeoDefaults>()
      .notNull()
      .default(sql.raw(`'${JSON.stringify(EEO_ALL_DECLINE)}'::jsonb`)),
    /** Non-EEO screening answers (work authorization, salary, notice period...). */
    preferences: jsonb("preferences").$type<ApplicationPreferences>().notNull().default(sql`'{}'::jsonb`),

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
/* outreach_drafts                                                            */
/* -------------------------------------------------------------------------- */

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

    status: outreachStatus("status").notNull().default("DRAFT"),
    approvedAt: tstz("approved_at"),
    sentAt: tstz("sent_at"),
    failureReason: text("failure_reason"),

    model: text("model"),
    promptVersion: text("prompt_version"),

    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("outreach_drafts_user_status_idx").on(t.userId, t.status),
    index("outreach_drafts_application_idx").on(t.applicationId),
    check(
      "outreach_drafts_has_contact",
      sql`${t.recruiterEmail} is not null or ${t.recruiterLinkedinUrl} is not null`,
    ),
    check(
      "outreach_drafts_channel_matches_contact",
      sql`(${t.channel} <> 'EMAIL' or ${t.recruiterEmail} is not null) and (${t.channel} <> 'LINKEDIN' or ${t.recruiterLinkedinUrl} is not null)`,
    ),
    // Human-approval gate enforced in the database: nothing is APPROVED or SENT without a recorded approval.
    check(
      "outreach_drafts_approval_gate",
      sql`${t.status} not in ('APPROVED','SENT') or ${t.approvedAt} is not null`,
    ),
    check("outreach_drafts_sent_requires_ts", sql`${t.status} <> 'SENT' or ${t.sentAt} is not null`),
  ],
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

export const outreachDraftsRelations = relations(outreachDrafts, ({ one }) => ({
  user: one(users, { fields: [outreachDrafts.userId], references: [users.id] }),
  application: one(applications, { fields: [outreachDrafts.applicationId], references: [applications.id] }),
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
export type ApplicationStatus = (typeof applicationStatus.enumValues)[number];
