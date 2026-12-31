import { Suspense } from "react";
import { PageSkeleton } from "@/components/page-skeleton";
import { Badge } from "@/components/ui/badge";
import { FeatureCard } from "@/components/ui/feature-card";
import { pageClass } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { DeleteAccount } from "@/components/your-data/delete-account";
import { db } from "@/db";
import { loadDataCounts } from "@/db/account-data";
import { getDemoSettings } from "@/db/demo-mode";
import { NEVER_SENT_TO_AI, SENT_TO_AI, storedItems } from "@/domain/your-data";
import { configuredAi, recipients } from "@/lib/ai-companies-server";
import { isOpsAdmin } from "@/lib/ops-access";
import { verifySession } from "@/lib/session";

const rowClass = "flex items-start justify-between gap-3 py-2.5 text-sm";

function Pairs({ rows }: { rows: readonly { name: string; text: string }[] }) {
  return (
    <dl className="divide-y divide-line">
      {rows.map((r) => (
        <div key={r.name} className="py-2.5 text-sm">
          <dt className="font-medium">{r.name}</dt>
          <dd className="mt-0.5 text-muted">{r.text}</dd>
        </div>
      ))}
    </dl>
  );
}

async function YourDataContent() {
  const session = await verifySession();
  const [counts, owner, demo] = await Promise.all([loadDataCounts(db, session.userId), isOpsAdmin(db, session), getDemoSettings(db, session.userId)]);
  const ai = configuredAi();

  return (
    <main className={pageClass}>
      <PageHeader title="Your data" subtitle="What ApplyOS keeps, who can read it, and how to delete it." />

      <FeatureCard title="Who can read it" status={owner ? "You run this server, so you could read what everyone on it saves." : "You, and the person who runs this server."}>
        <p className="max-w-[65ch] text-sm text-muted">
          {owner
            ? "That includes the encrypted parts, because the key is on the server too. Other accounts only ever see their own data."
            : "They could read everything here, the encrypted parts too, because the key is on the server. Use ApplyOS only if you trust them. Other accounts can't see your data."}
        </p>
      </FeatureCard>

      <FeatureCard title="What is saved" status="Encrypted parts can't be read from a copy of the database alone.">
        <ul className="divide-y divide-line">
          {storedItems(counts).map((item) => (
            <li key={item.what} className={rowClass}>
              <span className="min-w-0">
                <span className="block font-medium">{item.what}</span>
                <span className="mt-0.5 block text-muted">{item.detail}</span>
              </span>
              {item.encrypted ? <Badge variant="verified">Encrypted</Badge> : null}
            </li>
          ))}
        </ul>
        <p className="text-sm text-muted">Your ApplyOS password is kept only in a form nobody can turn back into the password.</p>
      </FeatureCard>

      <FeatureCard title="What goes to AI" status={ai.length === 0 ? "Nothing: no AI is set up on this server." : `${ai.length === 1 ? "One service is" : `${ai.length} services are`} set up on this server.`}>
        {ai.length > 0 ? (
          <Pairs
            rows={[
              ...ai.map((a) => ({ name: a.name, text: a.why })),
              { name: "What they get", text: SENT_TO_AI },
              { name: "What they never get", text: NEVER_SENT_TO_AI },
            ]}
          />
        ) : null}
      </FeatureCard>

      <FeatureCard title="What else leaves this server">
        <Pairs rows={recipients(counts.mailConnected).map((r) => ({ name: r.to, text: r.what }))} />
      </FeatureCard>

      <DeleteAccount demo={demo.on} />
    </main>
  );
}

export default function YourDataPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <YourDataContent />
    </Suspense>
  );
}
