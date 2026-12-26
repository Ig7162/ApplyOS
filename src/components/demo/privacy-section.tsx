import { buttonClass } from "@/components/ui/button";
import { FeatureCard } from "@/components/ui/feature-card";
import type { DemoSettings } from "@/db/demo-mode";
import { DemoOption, DemoToggle } from "./demo-toggle";

export function PrivacySection({ settings }: { settings: DemoSettings }) {
  return (
    <FeatureCard collapsible defaultOpen={settings.on} level={3} id="privacy" title="Demo mode" status={settings.on ? "On · your details are masked on screen" : "Off"}>
      <p className="text-sm text-muted">
        For screen sharing: made-up name and contact details on screen. Applications still use your real ones. The live browser is not masked.
      </p>
      <DemoToggle on={settings.on} className={buttonClass(settings.on ? "secondary" : "primary", "self-start")} />
      <DemoOption name="hideSchool" label="Hide school (show “State University”)" checked={settings.hideSchool} />
      <DemoOption name="hideEmployers" label="Hide employers (show “Acme Corp”)" checked={settings.hideEmployers} />
    </FeatureCard>
  );
}
