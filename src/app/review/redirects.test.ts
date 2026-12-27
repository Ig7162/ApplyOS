import { describe, expect, it } from "vitest";
import nextConfig from "../../../next.config";

describe("screens that became the question deck", () => {
  it("sends the old ask-once page to the deck", async () => {
    expect(await nextConfig.redirects!()).toEqual([{ source: "/review/xray", destination: "/review/questions", permanent: false }]);
  });
});
