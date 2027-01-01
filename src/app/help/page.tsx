import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { DocPage, DocRows, DocSection } from "@/components/legal/doc-page";
import { StepArt, type StepArtName } from "@/components/legal/step-art";
import { cardClass } from "@/components/ui/card";
import { ARCHIVE_AFTER_DAYS } from "@/domain/archive";

export const metadata: Metadata = { title: "Help · ApplyOS" };

const STEPS: { art: StepArtName; title: string; text: string }[] = [
  {
    art: "add",
    title: "You add a job",
    text: "Paste its link on Applications, or press Queue on Jobs. Fill in your Profile and upload a resume first.",
  },
  {
    art: "fill",
    title: "ApplyOS fills the form",
    text: "It opens the job in a browser on the server and types from your profile, resume and saved answers. AI may write some answers.",
  },
  {
    art: "ask",
    title: "It asks when it's stuck",
    text: "A question it can't answer, a sign-in or a CAPTCHA is yours. If you're away, it saves the application and closes the browser.",
  },
  {
    art: "submit",
    title: "You check and press Submit",
    text: "Nothing is sent without your tap, unless you switched on automatic submission.",
  },
];

const WORDS = [
  { name: "Queue", text: "Add a job to the list ApplyOS works through." },
  { name: "Do it now", text: "This job goes first, and you're told when it's filled." },
  { name: "Read forms first", text: "ApplyOS looks at a form before filling it and asks its questions together. On unless you turn it off. It doesn't type or submit anything while looking." },
  { name: "Needs you", text: "A job is waiting for you to do something." },
  { name: "Saved for you", text: "ApplyOS closed the browser and kept the job. Nothing was sent." },
  { name: "Open & finish", text: "Opens a new browser and fills the form again, using what was saved." },
  { name: "Ready to submit", text: "Every required answer was checked on the page." },
  { name: "Filled, not checked yet", text: "The form is filled, but ApplyOS couldn't confirm it. Look it over." },
  { name: "Open & check", text: "Reopens a saved form that hasn't been checked." },
  { name: "Check this", text: "ApplyOS is not sure of this answer. Read it." },
  { name: "Live view", text: "Watch the browser that is filling your form. Take control lets you click and type in it, when the job is waiting for you." },
  { name: "Submit lock", text: "A switch for test runs. While it's on nothing is sent, and you can't take control in the live view." },
  { name: "Automatic submission", text: "ApplyOS presses Submit itself when every check passes. Off unless you turn it on." },
  { name: "Archived", text: `A saved job you haven't touched for ${ARCHIVE_AFTER_DAYS} days. It leaves your waiting list. Nothing is deleted, and you can restore it.` },
  { name: "Not ready yet", text: "ApplyOS has lately failed to finish forms on this site, so the job is held. Apply yourself, or press Run anyway." },
  { name: "Demo mode", text: "Hides your details on screen for recording or sharing. The live view still shows real data." },
];

function Question({ q, children }: { q: string; children: ReactNode }) {
  return (
    <div className="py-3">
      <h3 className="font-medium">{q}</h3>
      <div className="mt-1 flex flex-col gap-1.5 text-muted">{children}</div>
    </div>
  );
}

export default function HelpPage() {
  return (
    <DocPage title="Help" subtitle="How ApplyOS works, in plain words.">
      <DocSection title="What happens when I press Apply">
        <ol className="grid gap-3 sm:grid-cols-2">
          {STEPS.map((step, i) => (
            <li key={step.art} className={`${cardClass} flex flex-col gap-3`}>
              <StepArt name={step.art} />
              <h3 className="font-semibold">
                <span className="font-mono">{i + 1}.</span> {step.title}
              </h3>
              <p className="text-muted">{step.text}</p>
            </li>
          ))}
        </ol>
      </DocSection>

      <DocSection title="Words you'll see">
        <DocRows rows={WORDS} />
      </DocSection>

      <DocSection title="Common questions">
        <div className="divide-y divide-line rounded-xl border border-line bg-card px-3.5">
          <Question q="Will it submit by itself?">
            <p>
              No, unless you turn on Automatic submission under Profile &gt; Automation. Then it sends only applications that pass every check. If you
              also turn on auto-queue, a job can be sent with no step from you.
            </p>
          </Question>
          <Question q="What about CAPTCHAs?">
            <p>ApplyOS never solves them. Open the live view, take control and do the check yourself.</p>
          </Question>
          <Question q="What happens to my passwords?">
            <p>Your ApplyOS password is stored only in a form nobody can turn back. Passwords you type into a job site in the live view are not saved.</p>
            <p>
              Two kinds are saved, encrypted: a Gmail app password, if you connect your inbox, and passwords for job-site accounts ApplyOS makes for you.
              It asks before making one, unless it is a Workday account and you switched on “Create accounts without asking”. It never makes
              Amazon, LinkedIn, Indeed or ADP accounts.
            </p>
          </Question>
          <Question q="What goes to AI?">
            <p>
              If this server has AI set up: your work, school, skills and other resume details, and the job&apos;s description. Not the email, phone,
              street address or pay in your profile. The <Link href="/privacy" className="text-link underline">privacy notice</Link> has the full list.
            </p>
          </Question>
          <Question q="Who can see my data?">
            <p>You, and the person who runs this server. Other accounts can&apos;t.</p>
          </Question>
          <Question q="How do I delete my account?">
            <p>More &gt; Your data &gt; Delete my account. Applications already sent stay with the companies.</p>
          </Question>
        </div>
      </DocSection>
    </DocPage>
  );
}
