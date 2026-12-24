import { beforeEach, describe, expect, it, vi } from "vitest";
import { findStartupsNowAction } from "./actions";

const state = vi.hoisted(() => ({ admin: false, enabled: true, enqueue: vi.fn() }));
vi.mock("@/db", () => ({ db: {} }));
vi.mock("@/lib/session", () => ({ verifySession: async () => ({ userId: "u", email: "u@example.com" }) }));
vi.mock("@/lib/ops-access", () => ({ isOpsAdmin: async () => state.admin }));
vi.mock("@/lib/env", () => ({
  env: {
    get STARTUP_DISCOVERY_ENABLED() {
      return state.enabled;
    },
  },
}));
vi.mock("@/lib/queue-server", () => ({ getJobSyncQueue: () => ({}), getJobFeedQueue: () => ({}) }));
vi.mock("@/queue/enqueue", () => ({ enqueueStartupDiscoveryNow: state.enqueue, enqueueJobFeedNow: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

beforeEach(() => state.enqueue.mockReset());

describe("find startups now", () => {
  it("is for admins only, and does nothing while discovery is off", async () => {
    state.admin = false;
    expect((await findStartupsNowAction()).error).toBeDefined();
    state.admin = true;
    state.enabled = false;
    expect((await findStartupsNowAction()).error).toBeDefined();
    expect(state.enqueue).not.toHaveBeenCalled();
    state.enabled = true;
    expect((await findStartupsNowAction()).ok).toBe(true);
    expect(state.enqueue).toHaveBeenCalledTimes(1);
  });
});
