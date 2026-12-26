export const QUEUE_APPLICATION_RUN = "application-run";
export const QUEUE_MAINTENANCE = "maintenance";
export const QUEUE_OUTREACH_SEND = "outreach-send";
export const QUEUE_JOB_SYNC = "job-sync";
export const QUEUE_RESUME_TAILOR = "resume-tailor";
export const QUEUE_JOB_FEED = "job-feed";
export const QUEUE_REFERRAL_DRAFT = "referral-draft";
export const QUEUE_OVERNIGHT = "overnight";
/** Look-only form reads (domain/xray.ts). */
export const QUEUE_XRAY = "xray";
/** Job name on the job-sync queue (the plain sync jobs are "sync" / "sync-now"). */
export const STARTUP_DISCOVERY_JOB = "startup-discovery";
/** Job name on the resume-tailor queue: sign in to the user's verification inbox once. */
export const MAIL_TEST_JOB = "mail-test";
/** Job name on the resume-tailor queue: rewrite one bullet of a draft. */
export const BULLET_REWRITE_JOB = "rewrite-bullet";
