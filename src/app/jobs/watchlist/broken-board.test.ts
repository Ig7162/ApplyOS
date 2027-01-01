import { beforeEach, describe, expect, it, vi } from "vitest";
import { findBoardAction, removeBrokenWatchAction, watchRowAction } from "./actions";

const ID = "7b0f5f0e-8c64-4f7e-9d21-0a8d3f6a9c11";
const state = vi.hoisted(() => ({
  demo: false,
  rows: [] as unknown[],
  found: { kind: "none" } as unknown,
  move: vi.fn(),
  remove: vi.fn(),
  search: vi.fn(),
}));
vi.mock("@/db", () => ({ db: {} }));
vi.mock("@/lib/session", () => ({ verifySession: async () => ({ userId: "u", email: "u@example.com" }) }));
vi.mock("@/db/demo-mode", () => ({ getDemoSettings: async () => ({ on: state.demo }) }));
vi.mock("@/db/watchlist", () => ({
  listWatchCompanies: async () => state.rows,
  moveWatchToBoard: state.move,
  removeWatchCompany: state.remove,
  acceptSuggestion: vi.fn(),
  addWatchCompany: vi.fn(),
  setWatchEnabled: vi.fn(),
}));
vi.mock("@/db/watch-names", () => ({ watchNames: async () => new Map([[ID, "Acme"]]) }));
vi.mock("@/lib/job-bridge-resolver", () => ({ findCurrentBoard: state.search }));
vi.mock("@/lib/env", () => ({ env: {} }));
vi.mock("@/lib/ops-access", () => ({ isOpsAdmin: async () => false }));
vi.mock("@/lib/queue-server", () => ({ getJobSyncQueue: () => ({}), getJobFeedQueue: () => ({}) }));
vi.mock("@/queue/enqueue", () => ({ enqueueStartupDiscoveryNow: vi.fn(), enqueueJobFeedNow: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

const form = (values: Record<string, string>) => {
  const data = new FormData();
  for (const [k, v] of Object.entries(values)) data.set(k, v);
  return data;
};

beforeEach(() => {
  state.demo = false;
  state.rows = [{ id: ID, ats: "GREENHOUSE", token: "acme", name: "acme", suggested: false, lastStatus: "NOT_FOUND" }];
  state.move.mockReset().mockResolvedValue("moved");
  state.remove.mockReset();
  state.search.mockReset().mockResolvedValue({ kind: "found", board: { ats: "ASHBY", token: "acme" } });
});

describe("a watched board that was not found", () => {
  it("is looked for by the company's name and the watch moved to it", async () => {
    const result = await findBoardAction({}, form({ id: ID }));
    expect(state.search).toHaveBeenCalledWith("Acme", { ats: "GREENHOUSE", token: "acme" }, expect.anything());
    expect(state.move).toHaveBeenCalledWith({}, "u", ID, { ats: "ASHBY", token: "acme" }, undefined);
    expect(result.message).toContain("Ashby");
  });

  it("says when nothing was found, and changes nothing", async () => {
    state.search.mockResolvedValue({ kind: "none" });
    expect((await findBoardAction({}, form({ id: ID }))).error).toContain("find");
    expect(state.move).not.toHaveBeenCalled();
  });

  it("only looks for the caller's own row that is missing its board", async () => {
    state.rows = [{ id: ID, ats: "GREENHOUSE", token: "acme", name: "acme", suggested: false, lastStatus: "OK" }];
    await findBoardAction({}, form({ id: ID }));
    state.rows = [];
    await findBoardAction({}, form({ id: ID }));
    expect(state.search).not.toHaveBeenCalled();
  });

  it("can be removed", async () => {
    await removeBrokenWatchAction({}, form({ id: ID }));
    expect(state.remove).toHaveBeenCalledWith({}, "u", ID);
  });

  it("changes nothing in demo mode", async () => {
    state.demo = true;
    expect((await findBoardAction({}, form({ id: ID }))).error).toMatch(/demo mode/);
    expect((await removeBrokenWatchAction({}, form({ id: ID }))).error).toMatch(/demo mode/);
    await watchRowAction(form({ id: ID, intent: "remove" }));
    expect(state.search).not.toHaveBeenCalled();
    expect(state.remove).not.toHaveBeenCalled();
  });
});
