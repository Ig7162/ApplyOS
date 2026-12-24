import { buttonClass } from "@/components/ui/button";
import { cardClass } from "@/components/ui/card";
import type { DemoSettings } from "@/db/demo-mode";
import { DemoOption, DemoToggle } from "./demo-toggle";

export function PrivacySection({ settings }: { settings: DemoSettings }) {
  return (
    <section id="privacy" aria-labelledby="privacy-title" className={`${cardClass} flex flex-col gap-3`}>
      <h2 id="privacy-title" className="text-lg font-semibold">Privacy: demo mode</h2>
      <p className="text-sm text-muted">
        For recording or sharing your screen. Pages show a made-up name, email, phone, city and links in place of yours. Nothing you
        have saved changes, and applications are still filled with your real details. The live browser is not masked.
      </p>
      <DemoToggle on={settings.on} className={buttonClass(settings.on ? "secondary" : "primary", "self-start")} />
      <DemoOption name="hideSchool" label="Hide school (show “State University”)" checked={settings.hideSchool} />
      <DemoOption name="hideEmployers" label="Hide employers (show “Acme Corp”)" checked={settings.hideEmployers} />
    </section>
  );
}
