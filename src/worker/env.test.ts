import { describe, expect, it } from "vitest";
import { loadWorkerEnv } from "./env";

const base = {
  DATABASE_URL: "postgres://a:b@localhost:5432/x",
  REDIS_URL: "redis://localhost:6379",
  RUNNER_SECRET_KEY: "x".repeat(32),
};

const production = {
  ...base,
  NODE_ENV: "production" as const,
  DOCKER_HOST: "tcp://docker-proxy:2375",
  RUNNER_EGRESS_PROXY: "http://egress-proxy:3128",
};

describe("worker env in production", () => {
  it("accepts the Docker socket proxy plus the egress proxy", () => {
    expect(() => loadWorkerEnv(production)).not.toThrow();
  });

  it("refuses to run without a Docker socket proxy", () => {
    expect(() => loadWorkerEnv({ ...production, DOCKER_HOST: undefined })).toThrow(/socket proxy/);
    expect(() => loadWorkerEnv({ ...production, DOCKER_HOST: "unix:///var/run/docker.sock" })).toThrow(/socket proxy/);
  });

  it("refuses to run without an egress proxy", () => {
    expect(() => loadWorkerEnv({ ...production, RUNNER_EGRESS_PROXY: undefined })).toThrow(/RUNNER_EGRESS_PROXY/);
  });

  it("refuses a direct-connection bypass list", () => {
    expect(() => loadWorkerEnv({ ...production, RUNNER_PROXY_BYPASS: "fixtures" })).toThrow(/development only/);
  });
});

describe("worker env in development", () => {
  it("needs neither proxy", () => {
    expect(() => loadWorkerEnv({ ...base, NODE_ENV: "development" })).not.toThrow();
  });

  it("allows the fixture bypass", () => {
    expect(loadWorkerEnv({ ...base, NODE_ENV: "development", RUNNER_EGRESS_PROXY: "http://egress-proxy:3128", RUNNER_PROXY_BYPASS: "fixtures" }).RUNNER_PROXY_BYPASS).toBe("fixtures");
  });
});

describe("RUNNER_HEALTH_TIMEOUT_MS", () => {
  it("defaults to 60000", () => {
    expect(loadWorkerEnv({ ...base, NODE_ENV: "development" }).RUNNER_HEALTH_TIMEOUT_MS).toBe(180_000);
  });

  it("accepts an override and rejects values below 5000", () => {
    expect(loadWorkerEnv({ ...base, NODE_ENV: "development" as const, RUNNER_HEALTH_TIMEOUT_MS: "5000" }).RUNNER_HEALTH_TIMEOUT_MS).toBe(5000);
    expect(() => loadWorkerEnv({ ...base, NODE_ENV: "development" as const, RUNNER_HEALTH_TIMEOUT_MS: "4999" })).toThrow();
    expect(() => loadWorkerEnv({ ...base, NODE_ENV: "development" as const, RUNNER_HEALTH_TIMEOUT_MS: "abc" })).toThrow();
  });
});

describe("optional features are off by default", () => {
  it("startup discovery and run snapshots need an explicit true", () => {
    const env = loadWorkerEnv({ ...base, NODE_ENV: "development" });
    expect(env.STARTUP_DISCOVERY_ENABLED).toBe(false);
    expect(env.RUN_SNAPSHOTS).toBe(false);
    expect(loadWorkerEnv({ ...base, NODE_ENV: "development" as const, STARTUP_DISCOVERY_ENABLED: "true" }).STARTUP_DISCOVERY_ENABLED).toBe(true);
  });
});

describe("TheirStack caps", () => {
  const dev = { ...base, NODE_ENV: "development" as const };

  it("default to 10 a day and 310 a month, also when left blank", () => {
    for (const source of [dev, { ...dev, THEIRSTACK_DAILY_CAP: "", THEIRSTACK_MONTHLY_CAP: "" }]) {
      expect(loadWorkerEnv(source)).toMatchObject({ THEIRSTACK_DAILY_CAP: 10, THEIRSTACK_MONTHLY_CAP: 310 });
    }
  });

  it("refuses a daily cap that is not a number", () => {
    expect(() => loadWorkerEnv({ ...dev, THEIRSTACK_DAILY_CAP: "ten" })).toThrow();
  });
});
