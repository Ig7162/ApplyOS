import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { DocList, DocPage, DocRows, DocSection, DraftNotice } from "@/components/legal/doc-page";
import { Badge } from "@/components/ui/badge";
import { DELETED_WITH_ACCOUNT, NEVER_SENT_TO_AI, NOT_DELETED, SENT_TO_AI, storedItems } from "@/domain/your-data";
import { configuredAi, recipients } from "@/lib/ai-companies-server";

export const metadata: Metadata = { title: "Privacy · ApplyOS" };

const RETENTION = [
  { name: "Your profile, resumes, applications, saved answers, contacts and drafts", text: "Until you delete them or your account." },
  { name: "Signing in", text: "You stay signed in for up to 30 days after you last used ApplyOS. A password reset link works for 30 minutes." },
  { name: "What was filled on each form", text: "30 days." },
  { name: "What you sent to each company (answers, resume, job post)", text: "Until you delete it or your account." },
  { name: "Answers held for a saved, unfinished application", text: "30 days. The application itself stays until you discard it." },
  { name: "Pictures taken just before and after Submit", text: "90 days." },
  { name: "Pictures of questions and filled forms waiting for you", text: "Until submitted or discarded, and 14 days at most." },
  { name: "Timeline of each run", text: "365 days. It holds field names, not answers. Pictures in it, if the operator turned them on, 30 days." },
  { name: "A form's questions, read before filling", text: "30 days." },
  { name: "Records of questions asked, and of sites that failed", text: "180 days for questions, 90 days for sites. No answers." },
  { name: "Technical copies of fields or forms that went wrong", text: "30 days for a field, 90 days for a blank form. Typed values are left out." },
  { name: "AI results kept for you to read again", text: "Company briefs, contact finding and mock screening: 7 days. A polished portfolio text: 90 days." },
];

/** Which services this server is set up to use is read on each visit, never while building. */
async function Services() {
  await connection();
  const ai = configuredAi();
  return (
    <>
      <DocSection title="What goes to AI">
        {ai.length === 0 ? (
          <p>No AI service is set up on this server, so nothing is sent to one.</p>
        ) : (
          <>
            <DocRows rows={ai.map((a) => ({ name: a.name, text: a.why }))} />
            <DocRows rows={[{ name: "What they get", text: SENT_TO_AI }, { name: "What they never get", text: NEVER_SENT_TO_AI }]} />
            <p>Depending on what you use, they also get:</p>
            <DocList
              items={[
                "The questions and choices on a form, and parts of job and company web pages.",
                "Before an automatic submission: the answers about to be sent, with email, phone, address, pay and files hidden.",
                "For a message you ask to have written: the other person's name, job title and company, and any note you add.",
              ]}
            />
            <p>Each AI company has its own terms on what it keeps: [AI PROVIDER TERMS LINKS].</p>
          </>
        )}
      </DocSection>

      <DocSection title="What else leaves this server">
        <DocRows rows={recipients(true).map((r) => ({ name: r.to, text: r.what }))} />
        <p>
          ApplyOS also reads public job lists (company job boards and a public list on GitHub). Looking for a job you pasted from LinkedIn or Indeed
          sends the company name you typed, as a web address, to job board services.
        </p>
      </DocSection>
    </>
  );
}

export default function PrivacyPage() {
  return (
    <DocPage title="Privacy" subtitle="What this ApplyOS server keeps, who can read it, and how to delete it.">
      <DraftNotice />

      <DocSection title="Who runs this server">
        <p>[OPERATOR NAME]. Contact: [CONTACT EMAIL]. The server is in [SERVER LOCATION]. In effect from [EFFECTIVE DATE].</p>
      </DocSection>

      <DocSection title="Who can read your data">
        <p>
          You, and the person who runs this server. They can read everything, the encrypted parts too, because the key is on the server. Use ApplyOS
          only if you trust them. Other accounts can&apos;t see your data.
        </p>
        <p>The list of company job boards that ApplyOS watches for openings is shared by everyone on the server.</p>
      </DocSection>

      <DocSection title="What is saved">
        <ul className="divide-y divide-line rounded-xl border border-line bg-card px-3.5">
          {storedItems(null).map((item) => (
            <li key={item.what} className="flex items-start justify-between gap-3 py-2.5">
              <span className="min-w-0">
                <span className="block font-medium">{item.what}</span>
                <span className="mt-0.5 block text-muted">{item.detail}</span>
              </span>
              {item.encrypted ? <Badge variant="verified">Encrypted</Badge> : null}
            </li>
          ))}
        </ul>
        <p>Also saved:</p>
        <DocList
          items={[
            "Your ApplyOS password, only in a form nobody can turn back into the password.",
            "For each sign-in: the time, your browser and, when the server can see it, your IP address.",
            "When you press Submit, or click or type in the live view: a record with the time and the kind of device and browser.",
            "When you agreed to these notices, and which version.",
          ]}
        />
        <p>
          ApplyOS sets a cookie to keep you signed in, and one for light or dark mode if you choose it. It has no advertising or analytics trackers.
        </p>
      </DocSection>

      <DocSection title="Gmail and job-site sign-ins">
        <DocList
          items={[
            "Connecting Gmail is optional. You give a Google app password. Such a password can open your whole mailbox.",
            "ApplyOS uses it only while a job waits for an emailed code or link, and when you test the connection. It searches your inbox for mail from that job site, marks, moves and deletes nothing, and does not save the messages or codes.",
            "An account on a job site is made only after you say so. Switching on “Create accounts without asking” covers Workday only. The password is stored encrypted. You can see it after typing your ApplyOS password again.",
            "Some sites ask only for your email and then send a code. ApplyOS types your email there after you say so.",
            "Deleting a saved account here removes only ApplyOS's copy. The account stays on the employer's site.",
            "Passwords you type into a job site in the live view are not saved.",
          ]}
        />
      </DocSection>

      <Suspense fallback={<p className="text-sm text-muted">Loading the services this server uses…</p>}>
        <Services />
      </Suspense>

      <DocSection title="How long it is kept">
        <DocRows rows={RETENTION} />
        <p>
          If the operator runs the nightly backup, it keeps a copy of the last 7 days and the last 4 Sundays. Extra copies made when restoring are kept
          for 14 days. Copies the operator sends to other storage are not removed automatically.
        </p>
      </DocSection>

      <DocSection title="Deleting your data">
        <p>Delete your account under More &gt; Your data. It removes, right away:</p>
        <DocList items={DELETED_WITH_ACCOUNT} />
        <p>It does not remove:</p>
        <DocList items={NOT_DELETED} />
        <p>
          It also can&apos;t recall emails already sent, including password reset mail in the operator&apos;s Sent folder, or a failure report already
          sent to GitHub. The account that looks after the server can&apos;t be deleted there while other people have accounts. Questions or requests:
          [CONTACT EMAIL].
        </p>
      </DocSection>
    </DocPage>
  );
}
