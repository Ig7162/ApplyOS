import { expect, it } from "vitest";
import { ashbyFieldsSchema } from "./ashby/enumerate";
import { shapeError } from "./shape-error";

it("names the part of the form that was refused, and nothing from the page", () => {
  const field = { id: "x".repeat(500), selector: "#a", label: "A secret question", kind: "text", required: true, filled: false, eeoSection: false };
  const parsed = ashbyFieldsSchema.safeParse([field]);
  if (parsed.success) throw new Error("expected a refusal");
  const { message } = shapeError("Ashby form enumeration", parsed.error);
  expect(message).toBe("Ashby form enumeration returned an unexpected shape: [0].id too_big");
  expect(message).not.toContain("secret");
});
