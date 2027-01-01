import { APIError } from "better-auth/api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TERMS_REQUIRED, TERMS_VERSION } from "@/domain/terms";
import { requestResetAction, resetPasswordAction, signUpAction } from "./actions-auth";

const api = vi.hoisted(() => ({ requestPasswordReset: vi.fn(), resetPassword: vi.fn(), signUpEmail: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getAuth: () => ({ api }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));

const form = (values: Record<string, string>) => {
  const data = new FormData();
  for (const [k, v] of Object.entries(values)) data.set(k, v);
  return data;
};
beforeEach(() => {
  api.requestPasswordReset.mockReset().mockResolvedValue({ status: true });
  api.resetPassword.mockReset().mockResolvedValue({ status: true });
  api.signUpEmail.mockReset().mockResolvedValue({});
  vi.stubEnv("RESET_MAIL_GMAIL_ADDRESS", "owner@gmail.com");
  vi.stubEnv("RESET_MAIL_APP_PASSWORD", "abcd efgh ijkl mnop");
});
afterEach(() => vi.unstubAllEnvs());

describe("forgot password", () => {
  it("says plainly when it is not set up, and asks for nothing", async () => {
    vi.stubEnv("RESET_MAIL_APP_PASSWORD", "");
    expect((await requestResetAction({}, form({ email: "a@b.co" }))).error).toMatch(/isn't set up here/);
    expect(api.requestPasswordReset).not.toHaveBeenCalled();
  });

  it("gives one answer, whatever Better Auth says about the email", async () => {
    expect(await requestResetAction({}, form({ email: " A@B.co " }))).toEqual({ sent: true });
    expect(api.requestPasswordReset).toHaveBeenCalledWith(expect.objectContaining({ body: { email: "a@b.co" } }));
    api.requestPasswordReset.mockRejectedValue(new APIError("BAD_REQUEST", { message: "no such user" }));
    expect(await requestResetAction({}, form({ email: "a@b.co" }))).toEqual({ sent: true });
    expect(await requestResetAction({}, form({ email: "nope" }))).toEqual({ error: "Enter a valid email." });
  });
});

describe("choosing a new password", () => {
  const token = "t".repeat(24);
  it("saves it and goes to sign in", async () => {
    await expect(resetPasswordAction({}, form({ token, password: "a brand new passphrase" }))).rejects.toThrow("redirect /login?reset=1");
    expect(api.resetPassword).toHaveBeenCalledWith(expect.objectContaining({ body: { token, newPassword: "a brand new passphrase" } }));
  });

  it("explains a short password, and a used or missing link", async () => {
    expect((await resetPasswordAction({}, form({ token, password: "short" }))).fieldErrors?.password).toEqual(["Use at least 12 characters"]);
    expect((await resetPasswordAction({}, form({ token: "", password: "a brand new passphrase" }))).error).toMatch(/expired or was already used/);
    api.resetPassword.mockRejectedValue(new APIError("BAD_REQUEST", { message: "invalid token" }));
    expect((await resetPasswordAction({}, form({ token, password: "a brand new passphrase" }))).error).toMatch(/expired or was already used/);
  });
});

describe("signing up", () => {
  const person = { name: "Ada", email: "a@b.co", password: "a brand new passphrase" };

  it("refuses an unticked box, or an earlier version, before any account is asked for", async () => {
    for (const extra of [{}, { acceptedTerms: "on" }] as Record<string, string>[]) {
      expect((await signUpAction({}, form({ ...person, ...extra }))).fieldErrors?.acceptedTerms).toEqual([TERMS_REQUIRED]);
    }
    expect(api.signUpEmail).not.toHaveBeenCalled();
  });

  it("passes the agreed version on", async () => {
    await expect(signUpAction({}, form({ ...person, acceptedTerms: TERMS_VERSION }))).rejects.toThrow("redirect /dashboard");
    expect(api.signUpEmail).toHaveBeenCalledWith(expect.objectContaining({ body: { ...person, acceptedTerms: TERMS_VERSION } }));
  });
});
