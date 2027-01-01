import { describe, expect, it } from "vitest";
import { tidySlug } from "./company-name";

describe("a readable name from a board slug", () => {
  it("only capitalises a slug it cannot split", () => {
    expect(tidySlug("agentdynamics")).toBe("Agentdynamics");
    expect(tidySlug("blue-sky_labs")).toBe("Blue Sky Labs");
    expect(tidySlug("OpenAI")).toBe("OpenAI");
  });

  it("drops recruiting suffixes, and a year that goes with them or stands apart", () => {
    expect(tidySlug("asteraearlycareer2027")).toBe("Astera");
    expect(tidySlug("acme-early-careers")).toBe("Acme");
    expect(tidySlug("acmenewgrad")).toBe("Acme");
    expect(tidySlug("acme-2027")).toBe("Acme");
    expect(tidySlug("acme-careers")).toBe("Acme");
  });

  it("keeps what might be part of the name", () => {
    expect(tidySlug("summit2030")).toBe("Summit2030");
    expect(tidySlug("smartcareers")).toBe("Smartcareers");
    expect(tidySlug("earlycareer")).toBe("Earlycareer");
    expect(tidySlug("xcampus")).toBe("Xcampus");
  });
});
