import { FeatureCard } from "@/components/ui/feature-card";
import { ThemeToggle } from "./theme-toggle";

export function AppearanceSection() {
  return (
    <FeatureCard level={3} id="appearance" title="Appearance" status="System follows your device. Saved in this browser only.">
      <div className="max-w-xs">
        <ThemeToggle label="Theme" />
      </div>
    </FeatureCard>
  );
}
