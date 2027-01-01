import type { Metadata } from "next";
import Link from "next/link";
import { DocList, DocPage, DocSection, DraftNotice } from "@/components/legal/doc-page";

export const metadata: Metadata = { title: "Terms of use · ApplyOS" };

export default function TermsPage() {
  return (
    <DocPage title="Terms of use" subtitle="The rules for using this ApplyOS server.">
      <DraftNotice />

      <DocSection title="Who these terms are with">
        <p>
          This server is run by [OPERATOR NAME] (&quot;the operator&quot;). Contact: [CONTACT EMAIL]. In effect from [EFFECTIVE DATE]. You must be at
          least [MINIMUM AGE] to use it.
        </p>
      </DocSection>

      <DocSection title="What ApplyOS does">
        <p>
          ApplyOS fills in job application forms in a browser on the server, using what you give it. Some answers, resumes, letters and messages are
          written by AI.
        </p>
      </DocSection>

      <DocSection title="You are responsible for what you send">
        <DocList
          items={[
            "Everything you tell ApplyOS about yourself must be true.",
            "Check answers, resumes, letters and messages before they go out. AI and the form filler can be wrong.",
            "Each application sent from your account is yours, whether you press Submit or you switched on automatic submission.",
            "With automatic submission on, an application can be sent without you reading it. It can't be taken back.",
            "Agreements, signatures and account sign-ups made with the permissions you switched on are yours too.",
          ]}
        />
      </DocSection>

      <DocSection title="No promise of a job">
        <p>
          ApplyOS does not promise a job, an interview or a reply. It does not promise that every form can be filled, filled correctly or received by the
          employer.
        </p>
      </DocSection>

      <DocSection title="Job sites have their own terms">
        <p>
          Each employer and job site has its own terms and privacy notice, and they apply to you. Some sites don&apos;t allow automated tools. Whether to
          use ApplyOS on a site is your decision and your responsibility.
        </p>
      </DocSection>

      <DocSection title="Don't misuse it">
        <DocList
          items={[
            "Apply only for yourself. Don't pretend to be someone else.",
            "Add only information about other people that you are allowed to use.",
            "Don't use outreach to spam or harass anyone, and follow the laws on email.",
            "Don't try to get around a site that blocks you, or to solve CAPTCHAs by machine.",
            "Don't try to reach other people's data, or to break or overload the server.",
          ]}
        />
        <p>The operator may stop an account that does these things.</p>
      </DocSection>

      <DocSection title="Deleting your account">
        <p>
          You can delete your account at any time under More &gt; Your data. That does not withdraw applications or emails already sent, or close
          accounts made for you on job sites. One exception: the account that looks after the server can&apos;t be deleted there while other people have
          accounts. The <Link href="/privacy" className="text-link underline">privacy notice</Link> says what is deleted.
        </p>
      </DocSection>

      <DocSection title="Legal terms still to be written">
        <DocList
          items={[
            "Warranties and limits of liability: [WARRANTY AND LIABILITY TERMS].",
            "Which law applies and where disputes are heard: [GOVERNING LAW AND JURISDICTION].",
            "How changes to these terms are announced: [HOW CHANGES ARE ANNOUNCED].",
          ]}
        />
      </DocSection>
    </DocPage>
  );
}
