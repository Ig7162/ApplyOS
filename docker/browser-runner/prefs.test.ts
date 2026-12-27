import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const script = readFileSync("docker/browser-runner/entrypoint.sh", "utf8");

describe("runner browser profile", () => {
  it("turns the password manager and autofill off in the writable profile", () => {
    const [, path, json] = /cat > (\S+) <<'PREFS'\n([\s\S]*?)\nPREFS/.exec(script) ?? [];
    expect(path).toBe("/tmp/profile/Default/Preferences");
    expect(script).toContain("--user-data-dir=/tmp/profile");
    expect(JSON.parse(json ?? "{}")).toMatchObject({
      credentials_enable_service: false,
      profile: { password_manager_enabled: false },
      autofill: { profile_enabled: false, credit_card_enabled: false },
    });
    expect(script).toContain("--password-store=basic");
    expect(script).toContain("--disable-features=PasswordManagerOnboarding,AutofillServerCommunication");
  });
});
