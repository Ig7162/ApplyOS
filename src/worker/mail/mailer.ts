import nodemailer, { type Transporter } from "nodemailer";

export interface OutgoingMail {
  /** The visible sender. The address is ours (SPF/DKIM aligned); the name is the user's. */
  readonly from: { readonly name: string; readonly address: string };
  /** Replies go to the user, not to us. */
  readonly replyTo: string;
  readonly to: string;
  readonly bcc?: string;
  readonly subject: string;
  /** Plain text only. */
  readonly text: string;
  /** Deterministic per (draft, version) so a duplicate delivery can be recognized and dropped by the receiver. */
  readonly messageId: string;
}

export interface Mailer {
  send(mail: OutgoingMail): Promise<void>;
}

/** Wraps any nodemailer transport (SMTP in production, a JSON transport in tests). */
export function createNodemailerMailer(transport: Transporter): Mailer {
  return {
    async send(mail) {
      await transport.sendMail({
        from: { name: mail.from.name, address: mail.from.address },
        replyTo: mail.replyTo,
        to: mail.to,
        ...(mail.bcc ? { bcc: mail.bcc } : {}),
        subject: mail.subject,
        text: mail.text,
        messageId: mail.messageId,
      });
    },
  };
}

/** `url` holds credentials (smtps://user:pass@host:465). It is never logged. Timeouts keep a hung server from pinning a job. */
export function createSmtpMailer(url: string): Mailer {
  return createNodemailerMailer(
    nodemailer.createTransport({ url, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 30_000 }),
  );
}
