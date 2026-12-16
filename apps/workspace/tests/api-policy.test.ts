import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createExecutionLimiter, parseRunnerRequest } from "../api/runner-policy.js";

describe("workspace runner policy", () => {
  it("accepts only the exact approved check and main branch", () => {
    assert.deepEqual(
      parseRunnerRequest({ operation: "checks.typecheck", branch: "main" }),
      { operation: "checks.typecheck", branch: "main" },
    );
  });

  it("rejects feature branches, unknown operations and custom command fields", () => {
    assert.equal(parseRunnerRequest({ operation: "checks.typecheck", branch: "feat/guided-workspace-angular" }), null);
    assert.equal(parseRunnerRequest({ operation: "shell.execute", branch: "main" }), null);
    assert.equal(parseRunnerRequest({ operation: "checks.lint", branch: "main", command: "id" }), null);
    assert.equal(parseRunnerRequest({ operation: "checks.lint", branch: "main", args: [] }), null);
  });

  it("rejects arrays, null and primitive request values", () => {
    assert.equal(parseRunnerRequest(null), null);
    assert.equal(parseRunnerRequest([]), null);
    assert.equal(parseRunnerRequest("checks.typecheck"), null);
  });

  it("allows only one in-flight sandbox per warm instance", () => {
    const limiter = createExecutionLimiter();
    const first = limiter.acquire();
    assert.equal(first.allowed, true);
    assert.deepEqual(limiter.acquire(), { allowed: false, reason: "busy" });
    first.release();
    assert.equal(limiter.acquire().allowed, true);
  });

  it("rate-limits bursts and releases capacity after the window expires", () => {
    let current = 10_000;
    const limiter = createExecutionLimiter({ maxRuns: 2, windowMs: 500, now: () => current });
    const first = limiter.acquire();
    first.release();
    const second = limiter.acquire();
    second.release();
    const limited = limiter.acquire();
    assert.equal(limited.allowed, false);
    assert.equal(limited.reason, "rate_limited");
    assert.equal(limited.retryAfterMs, 500);
    current += 501;
    assert.equal(limiter.acquire().allowed, true);
  });

  it("makes release idempotent", () => {
    const limiter = createExecutionLimiter();
    const lease = limiter.acquire();
    lease.release();
    lease.release();
    assert.equal(limiter.acquire().allowed, true);
  });
});
